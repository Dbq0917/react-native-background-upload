// @flow

import { NetworkStateTracker, createNetworkStateTracker } from './networkState';
import { createMemoryUploadQueueStorage } from './uploadQueueStorage';

export type UploadQueueItemStatus =
  | 'pending'
  | 'active'
  | 'retryWait'
  | 'failed';

export type UploadQueueItem = {
  key: string,
  sequence: number,
  uploadId: string,
  options: Object,
  status: UploadQueueItemStatus,
  attempts: number,
  revision: number,
  notBefore: ?number,
  lastError: ?string,
};

export type UploadQueueConfig = {
  startUpload: (options: Object) => Promise<string>,
  cancelUpload?: (uploadId: string) => Promise<boolean>,
  storage?: {
    load: () => Promise<?string>,
    save: (state: string) => Promise<void>,
  },
  networkProvider?: () => boolean | Promise<boolean>,
  networkState?: NetworkStateTracker,
  maxRetries?: number,
  retryBaseDelayMs?: number,
  retryMaxDelayMs?: number,
  retryDelay?: (attempt: number) => number,
  networkPollIntervalMs?: number,
  offlineConfirmations?: number,
  offlineHoldMs?: number,
  onlineConfirmations?: number,
  isSuccessfulResponse?: (responseCode: number) => boolean,
  now?: () => number,
  setTimeout?: Function,
  clearTimeout?: Function,
  onPersistenceError?: (error: Error) => void,
};

type ActiveUpload = {
  key: string,
  sequence: number,
  uploadId: string,
  revision: number,
};

const DEFAULT_CONFIG = {
  maxRetries: 2,
  retryBaseDelayMs: 1000,
  retryMaxDelayMs: 30000,
  networkPollIntervalMs: 2000,
  offlineConfirmations: 3,
  offlineHoldMs: 1000,
  onlineConfirmations: 1,
};

const STATUS_PENDING = 'pending';
const STATUS_ACTIVE = 'active';
const STATUS_RETRY_WAIT = 'retryWait';
const STATUS_FAILED = 'failed';

const now = () => Date.now();

const cloneOptions = options => ({ ...options });

const toNonNegativeInteger = (value: any, fallback: number): number => {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return fallback;
  }
  return Math.floor(number);
};

const errorMessage = error => {
  if (error == null) {
    return 'Unknown upload error';
  }
  if (typeof error === 'string') {
    return error;
  }
  return error.message || String(error);
};

const isSuccessfulResponse = (responseCode: number): boolean =>
  responseCode >= 200 && responseCode < 300;

/**
 * A stable identity for one target. Passing `queueKey` makes the target
 * explicit; otherwise a custom upload id, or the method/url/path tuple, is
 * used. Re-submitting the same key replaces the stored options in place.
 */
export const getUploadQueueKey = (options: Object): string => {
  if (options && typeof options.queueKey === 'string' && options.queueKey) {
    return `key:${options.queueKey}`;
  }
  if (
    options &&
    typeof options.customUploadId === 'string' &&
    options.customUploadId
  ) {
    return `id:${options.customUploadId}`;
  }
  const method = (options && options.method) || 'POST';
  return `${String(method).toUpperCase()}\n${options ? options.url : ''}\n${
    options ? options.path : ''
  }`;
};

const createUploadId = (sequence: number, random: () => number): string => {
  const randomPart = Math.floor(random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `rn-upload-${sequence}-${randomPart}`;
};

export class UploadQueue {
  _startUpload: (options: Object) => Promise<string>;
  _cancelUpload: ?(uploadId: string) => Promise<boolean>;
  _storage: {
    load: () => Promise<?string>,
    save: (state: string) => Promise<void>,
  };
  _network: NetworkStateTracker;
  _networkProvider: ?() => boolean | Promise<boolean>;
  _items: Array<UploadQueueItem>;
  _active: ?ActiveUpload;
  _nextSequence: number;
  _confirmedThrough: number;
  _timer: ?any;
  _networkTimer: ?any;
  _polling: boolean;
  _restorePromise: ?Promise<void>;
  _operationChain: Promise<void>;
  _persistChain: Promise<void>;
  _networkUnsubscribe: () => void;
  _config: UploadQueueConfig;
  _disposed: boolean;
  _random: () => number;

  constructor(config: UploadQueueConfig) {
    if (!config || typeof config.startUpload !== 'function') {
      throw new TypeError('UploadQueue requires a startUpload function');
    }

    this._config = { ...DEFAULT_CONFIG, ...config };
    this._startUpload = config.startUpload;
    this._cancelUpload = config.cancelUpload;
    this._storage = config.storage || createMemoryUploadQueueStorage();
    this._networkProvider = config.networkProvider;
    this._network =
      config.networkState ||
      createNetworkStateTracker({
        offlineConfirmations: this._config.offlineConfirmations,
        offlineHoldMs: this._config.offlineHoldMs,
        onlineConfirmations: this._config.onlineConfirmations,
        now: this._config.now,
        setTimeout: this._config.setTimeout,
        clearTimeout: this._config.clearTimeout,
      });
    this._items = [];
    this._active = null;
    this._nextSequence = 1;
    this._confirmedThrough = 0;
    this._timer = null;
    this._networkTimer = null;
    this._polling = false;
    this._restorePromise = null;
    this._operationChain = Promise.resolve();
    this._persistChain = Promise.resolve();
    this._disposed = false;
    this._random = Math.random;
    this._networkUnsubscribe = this._network.subscribe(nextState => {
      if (nextState === 'online') {
        this._schedule(0);
      } else {
        this._clearQueueTimer();
      }
    });
  }

  restore(): Promise<void> {
    if (!this._restorePromise) {
      this._restorePromise = this._restore();
    }
    return this._restorePromise;
  }

  enqueue(options: Object): Promise<string> {
    return this.restore().then(() =>
      this._withLock(async () => {
        const uploadId = await this._enqueue(options);
        this._ensureNetworkPolling();
        this._schedule(0);
        return uploadId;
      }),
    );
  }

  cancelUpload(uploadId: string): Promise<boolean> {
    return this.restore().then(() =>
      this._withLock(async () => {
        const item = this._findByUploadId(uploadId);
        if (!item) {
          return false;
        }

        const active =
          this._active && this._active.sequence === item.sequence
            ? this._active
            : null;
        this._items = this._items.filter(
          entry => entry.sequence !== item.sequence,
        );
        this._active = active ? null : this._active;

        await this._persist();

        if (active && this._cancelUpload) {
          try {
            await this._cancelUpload(uploadId);
          } catch (error) {
            this._reportPersistenceError(error);
          }
        }

        this._schedule(0);
        return true;
      }),
    );
  }

  setNetworkStatus(connected: boolean) {
    this._network.update(Boolean(connected));
  }

  getNetworkState() {
    return this._network.getState();
  }

  getPendingUploads(): Promise<Array<Object>> {
    return this.restore().then(() =>
      this._items.map(item => ({
        key: item.key,
        sequence: item.sequence,
        uploadId: item.uploadId,
        options: cloneOptions(item.options),
        status: item.status,
        attempts: item.attempts,
        notBefore: item.notBefore,
        lastError: item.lastError,
      })),
    );
  }

  getConfirmedThrough(): Promise<number> {
    return this.restore().then(() => this._confirmedThrough);
  }

  resume(): Promise<void> {
    return this.restore().then(() => {
      this._ensureNetworkPolling();
      this._schedule(0);
    });
  }

  handleUploadEvent(eventType: string, data: ?Object): Promise<void> {
    if (!data || !data.id) {
      return Promise.resolve();
    }
    return this.restore().then(() =>
      this._withLock(() => this._handleUploadEvent(eventType, data)),
    );
  }

  dispose() {
    this._disposed = true;
    this._clearQueueTimer();
    this._networkUnsubscribe();
    this._network.dispose();
    if (this._networkTimer != null) {
      (this._config.clearTimeout || clearTimeout)(this._networkTimer);
      this._networkTimer = null;
    }
  }

  async _restore() {
    let serialized = null;
    try {
      serialized = await this._storage.load();
    } catch (error) {
      this._reportPersistenceError(error);
    }

    if (serialized) {
      try {
        const parsed = JSON.parse(serialized);
        if (parsed && Array.isArray(parsed.items)) {
          this._items = parsed.items
            .filter(item => item && typeof item === 'object' && item.options)
            .map((item, index) => this._restoreItem(item, index));
          this._nextSequence = Math.max(
            toNonNegativeInteger(parsed.nextSequence, 1),
            this._items.reduce(
              (highest, item) => Math.max(highest, item.sequence + 1),
              1,
            ),
          );
          this._confirmedThrough = toNonNegativeInteger(
            parsed.confirmedThrough,
            0,
          );
        }
      } catch (error) {
        this._reportPersistenceError(error);
        this._items = [];
      }
    }

    this._items.forEach(item => {
      if (item.status === STATUS_ACTIVE) {
        item.status = STATUS_PENDING;
        item.notBefore = now();
      }
    });
    this._sortItems();
    await this._persist();
    this._ensureNetworkPolling();
    this._schedule(0);
  }

  _restoreItem(item: Object, index: number): UploadQueueItem {
    const sequence = toNonNegativeInteger(item.sequence, index + 1);
    const uploadId =
      typeof item.uploadId === 'string' && item.uploadId
        ? item.uploadId
        : createUploadId(sequence, this._random);
    const status =
      item.status === STATUS_FAILED
        ? STATUS_FAILED
        : item.status === STATUS_RETRY_WAIT
        ? STATUS_RETRY_WAIT
        : item.status === STATUS_ACTIVE
        ? STATUS_ACTIVE
        : STATUS_PENDING;

    return {
      key:
        typeof item.key === 'string' && item.key
          ? item.key
          : getUploadQueueKey(item.options),
      sequence,
      uploadId,
      options: cloneOptions(item.options),
      status,
      attempts: toNonNegativeInteger(item.attempts, 0),
      revision: Math.max(1, toNonNegativeInteger(item.revision, 1)),
      notBefore:
        item.notBefore == null ? null : toNonNegativeInteger(item.notBefore, 0),
      lastError: typeof item.lastError === 'string' ? item.lastError : null,
    };
  }

  async _enqueue(options: Object): Promise<string> {
    if (!options || typeof options !== 'object') {
      throw new TypeError('Upload options must be an object');
    }
    if (typeof options.url !== 'string' || !options.url) {
      throw new TypeError("Missing 'url' field.");
    }
    if (typeof options.path !== 'string' || !options.path) {
      throw new TypeError("Missing 'path' field.");
    }
    if (
      options.type != null &&
      options.type !== 'raw' &&
      options.type !== 'multipart'
    ) {
      throw new TypeError("'type' must be either 'raw' or 'multipart'.");
    }
    if (options.type === 'multipart') {
      if (typeof options.field !== 'string' || !options.field) {
        throw new TypeError("Missing 'field' field for multipart upload.");
      }
      if (
        options.parameters != null &&
        typeof options.parameters !== 'object'
      ) {
        throw new TypeError("'parameters' must be an object.");
      }
    } else if (options.parameters != null) {
      throw new TypeError(
        "'parameters' is supported only for multipart uploads.",
      );
    }
    if (options.headers != null && typeof options.headers !== 'object') {
      throw new TypeError("'headers' must be an object.");
    }
    if (
      options.notification != null &&
      typeof options.notification !== 'object'
    ) {
      throw new TypeError("'notification' must be an object.");
    }

    const key = getUploadQueueKey(options);
    const existing = this._items.find(item => item.key === key);
    const latestOptions = cloneOptions(options);

    if (existing) {
      existing.options = latestOptions;
      existing.revision += 1;
      existing.attempts = 0;
      existing.notBefore = null;
      existing.lastError = null;
      if (existing.status !== STATUS_ACTIVE) {
        existing.status = STATUS_PENDING;
      }
      await this._persist();
      return existing.uploadId;
    }

    const sequence = this._nextSequence++;
    const uploadId =
      typeof options.customUploadId === 'string' && options.customUploadId
        ? options.customUploadId
        : createUploadId(sequence, this._random);
    const item = {
      key,
      sequence,
      uploadId,
      options: latestOptions,
      status: STATUS_PENDING,
      attempts: 0,
      revision: 1,
      notBefore: null,
      lastError: null,
    };
    this._items.push(item);
    this._sortItems();
    await this._persist();
    return uploadId;
  }

  async _startItem(sequence: number) {
    if (this._active || this._disposed || !this._network.isOnline()) {
      return;
    }

    const item = this._items.find(entry => entry.sequence === sequence);
    if (!item || item.status === STATUS_FAILED) {
      return;
    }

    const currentTime = (this._config.now || now)();
    if (item.notBefore != null && item.notBefore > currentTime) {
      this._schedule(item.notBefore - currentTime);
      return;
    }

    item.status = STATUS_ACTIVE;
    item.attempts += 1;
    item.lastError = null;
    item.notBefore = null;
    const revision = item.revision;
    this._active = {
      key: item.key,
      sequence: item.sequence,
      uploadId: item.uploadId,
      revision,
    };

    await this._persist();

    const maxRetries = this._maxRetries(item);
    const nativeOptions = {
      ...item.options,
      customUploadId: item.uploadId,
      maxRetries: 0,
    };

    try {
      const uploadId = await this._startUpload(nativeOptions);
      if (typeof uploadId === 'string' && uploadId) {
        this._active = this._active && {
          ...this._active,
          uploadId,
        };
      }
      await this._persist();
    } catch (error) {
      await this._attemptFailed(item, revision, error, maxRetries);
    }
  }

  async _handleUploadEvent(eventType: string, data: Object) {
    if (eventType === 'progress') {
      return;
    }

    const active = this._active;
    if (active && active.uploadId !== data.id) {
      return;
    }

    const item = active
      ? this._items.find(entry => entry.sequence === active.sequence)
      : this._findByUploadId(data.id);
    if (!item) {
      if (active) {
        this._active = null;
        this._schedule(0);
      }
      return;
    }

    if (!active) {
      if (eventType === 'completed') {
        const responseCode =
          data.responseCode == null ? null : Number(data.responseCode);
        const successValidator =
          this._config.isSuccessfulResponse || isSuccessfulResponse;
        if (responseCode == null || successValidator(responseCode)) {
          await this._completeSuccess(item);
        }
      }
      return;
    }

    if (item.revision !== active.revision) {
      this._active = null;
      item.status = STATUS_PENDING;
      item.notBefore = null;
      await this._persist();
      this._schedule(0);
      return;
    }

    const maxRetries = this._maxRetries(item);
    if (eventType === 'completed') {
      const responseCode =
        data.responseCode == null ? null : Number(data.responseCode);
      const successValidator =
        this._config.isSuccessfulResponse || isSuccessfulResponse;
      if (responseCode == null || successValidator(responseCode)) {
        await this._completeSuccess(item);
      } else {
        await this._attemptFailed(
          item,
          active.revision,
          `HTTP ${responseCode}`,
          maxRetries,
        );
      }
      return;
    }

    await this._attemptFailed(
      item,
      active.revision,
      data.error || eventType,
      maxRetries,
    );
  }

  async _completeSuccess(item: UploadQueueItem) {
    this._items = this._items.filter(entry => entry.sequence !== item.sequence);
    this._active = null;
    this._confirmedThrough = Math.max(this._confirmedThrough, item.sequence);
    await this._persist();
    this._schedule(0);
  }

  async _attemptFailed(
    item: UploadQueueItem,
    revision: number,
    error: any,
    maxRetries: number,
  ) {
    if (item.revision !== revision) {
      this._active = null;
      item.status = STATUS_PENDING;
      item.notBefore = null;
      await this._persist();
      this._schedule(0);
      return;
    }

    this._active = null;
    item.lastError = errorMessage(error);
    if (item.attempts > maxRetries) {
      item.status = STATUS_FAILED;
      item.notBefore = null;
      await this._persist();
      this._schedule(0);
      return;
    }

    const delay = this._retryDelay(item.attempts);
    item.status = STATUS_RETRY_WAIT;
    item.notBefore = (this._config.now || now)() + delay;
    await this._persist();
    this._schedule(delay);
  }

  _schedule(delayMs: number = 0) {
    if (this._disposed || this._active || !this._network.isOnline()) {
      return;
    }

    this._clearQueueTimer();

    const item = this._items.find(entry => entry.status !== STATUS_FAILED);
    if (!item) {
      this._stopNetworkPolling();
      return;
    }
    if (item.status === STATUS_ACTIVE) {
      item.status = STATUS_PENDING;
    }

    const currentTime = (this._config.now || now)();
    const retryDelay =
      item.notBefore == null ? 0 : Math.max(0, item.notBefore - currentTime);
    const wait = Math.max(0, delayMs, retryDelay);
    if (wait > 0) {
      const setTimeoutFn = this._config.setTimeout || setTimeout;
      this._timer = setTimeoutFn(() => {
        this._timer = null;
        this._schedule(0);
      }, wait);
      return;
    }

    this._withLock(() => this._startItem(item.sequence)).catch(error => {
      this._reportPersistenceError(error);
    });
  }

  _maxRetries(item: UploadQueueItem): number {
    if (
      item.options.maxRetries != null &&
      Number.isFinite(Number(item.options.maxRetries))
    ) {
      return Math.max(0, Math.floor(Number(item.options.maxRetries)));
    }
    return toNonNegativeInteger(
      this._config.maxRetries,
      DEFAULT_CONFIG.maxRetries,
    );
  }

  _retryDelay(attempt: number): number {
    if (typeof this._config.retryDelay === 'function') {
      return Math.max(0, Number(this._config.retryDelay(attempt)) || 0);
    }
    const base = Math.max(0, Number(this._config.retryBaseDelayMs) || 0);
    const maximum = Math.max(0, Number(this._config.retryMaxDelayMs) || 0);
    return Math.min(maximum, base * Math.pow(2, Math.max(0, attempt - 1)));
  }

  _ensureNetworkPolling() {
    if (
      this._disposed ||
      this._polling ||
      !this._networkProvider ||
      this._items.length === 0
    ) {
      return;
    }

    this._polling = true;
    const poll = async () => {
      this._networkTimer = null;
      if (this._disposed || !this._networkProvider) {
        this._polling = false;
        return;
      }

      try {
        const result = await this._networkProvider();
        const connected =
          typeof result === 'object' && result != null
            ? result.isConnected
            : result;
        if (connected != null) {
          this.setNetworkStatus(Boolean(connected));
        }
      } catch (error) {
        // A failed probe is not proof that the network is down.
      }

      if (this._disposed || this._items.length === 0) {
        this._polling = false;
        return;
      }
      const setTimeoutFn = this._config.setTimeout || setTimeout;
      this._networkTimer = setTimeoutFn(
        poll,
        this._config.networkPollIntervalMs,
      );
    };
    poll();
  }

  _stopNetworkPolling() {
    this._polling = false;
    if (this._networkTimer != null) {
      (this._config.clearTimeout || clearTimeout)(this._networkTimer);
      this._networkTimer = null;
    }
  }

  _clearQueueTimer() {
    if (this._timer != null) {
      (this._config.clearTimeout || clearTimeout)(this._timer);
      this._timer = null;
    }
  }

  _findByUploadId(uploadId: string): ?UploadQueueItem {
    return this._items.find(item => item.uploadId === uploadId);
  }

  _sortItems() {
    this._items.sort((left, right) => left.sequence - right.sequence);
  }

  _withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const run = this._operationChain.then(operation, operation);
    this._operationChain = run.then(() => undefined, () => undefined);
    return run;
  }

  _persist(): Promise<void> {
    if (this._disposed) {
      return Promise.resolve();
    }
    const serialized = JSON.stringify({
      version: 1,
      nextSequence: this._nextSequence,
      confirmedThrough: this._confirmedThrough,
      items: this._items.map(item => ({
        key: item.key,
        sequence: item.sequence,
        uploadId: item.uploadId,
        options: item.options,
        status: item.status,
        attempts: item.attempts,
        revision: item.revision,
        notBefore: item.notBefore,
        lastError: item.lastError,
      })),
    });
    const write = () =>
      Promise.resolve(this._storage.save(serialized)).catch(error => {
        this._reportPersistenceError(error);
      });
    this._persistChain = this._persistChain.then(write, write);
    return this._persistChain;
  }

  _reportPersistenceError(error: Error) {
    if (typeof this._config.onPersistenceError === 'function') {
      this._config.onPersistenceError(error);
    }
  }
}

export const createUploadQueue = (config: UploadQueueConfig) =>
  new UploadQueue(config);
