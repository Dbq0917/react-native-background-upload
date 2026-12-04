// @flow

export type NetworkState = 'online' | 'offline';

export type NetworkStateOptions = {
  initialState?: NetworkState,
  offlineConfirmations?: number,
  offlineHoldMs?: number,
  onlineConfirmations?: number,
  now?: () => number,
  setTimeout?: Function,
  clearTimeout?: Function,
};

const DEFAULT_OPTIONS = {
  initialState: 'online',
  offlineConfirmations: 3,
  offlineHoldMs: 1000,
  onlineConfirmations: 1,
};

/**
 * Tracks connectivity with hysteresis. Going offline requires several
 * consecutive offline samples and a hold window. Coming back online is
 * intentionally faster so queued uploads are not blocked by a flapping
 * connection.
 */
export class NetworkStateTracker {
  _state: NetworkState;
  _offlineSamples: number;
  _onlineSamples: number;
  _firstOfflineAt: ?number;
  _offlineTimer: ?any;
  _listeners: Array<(next: NetworkState, previous: NetworkState) => void>;
  _options: NetworkStateOptions;

  constructor(options: NetworkStateOptions = {}) {
    this._options = { ...DEFAULT_OPTIONS, ...options };
    this._state = this._options.initialState || 'online';
    this._offlineSamples = 0;
    this._onlineSamples = 0;
    this._firstOfflineAt = null;
    this._offlineTimer = null;
    this._listeners = [];
  }

  getState(): NetworkState {
    return this._state;
  }

  isOnline(): boolean {
    return this._state === 'online';
  }

  subscribe(listener: (next: NetworkState, previous: NetworkState) => void) {
    this._listeners.push(listener);
    return () => {
      this._listeners = this._listeners.filter(item => item !== listener);
    };
  }

  /**
   * Feeds one connectivity sample into the tracker.
   */
  update(connected: boolean, at?: number): NetworkState {
    const timestamp = at == null ? (this._options.now || Date.now)() : at;

    if (connected) {
      this._onlineSamples += 1;
      this._offlineSamples = 0;
      this._firstOfflineAt = null;
      this._clearOfflineTimer();

      if (
        this._state === 'offline' &&
        this._onlineSamples >= (this._options.onlineConfirmations || 1)
      ) {
        this._setState('online');
      }
    } else {
      this._offlineSamples += 1;
      this._onlineSamples = 0;
      if (this._firstOfflineAt == null) {
        this._firstOfflineAt = timestamp;
      }
      this._evaluateOffline(timestamp);
    }

    return this._state;
  }

  dispose() {
    this._clearOfflineTimer();
    this._listeners = [];
  }

  _evaluateOffline(at: number) {
    if (
      this._state !== 'offline' &&
      this._offlineSamples >= (this._options.offlineConfirmations || 1) &&
      this._firstOfflineAt != null &&
      at - this._firstOfflineAt >= (this._options.offlineHoldMs || 0)
    ) {
      this._setState('offline');
      this._clearOfflineTimer();
      return;
    }

    if (this._state !== 'offline' && this._firstOfflineAt != null) {
      this._armOfflineTimer(at);
    }
  }

  _armOfflineTimer(at: number) {
    this._clearOfflineTimer();
    const holdMs = this._options.offlineHoldMs || 0;
    const remaining = Math.max(0, this._firstOfflineAt + holdMs - at);
    const setTimeoutFn = this._options.setTimeout || setTimeout;
    const now = this._options.now || Date.now;

    this._offlineTimer = setTimeoutFn(() => {
      this._offlineTimer = null;
      if (this._state === 'offline' || this._firstOfflineAt == null) {
        return;
      }
      const timestamp = now();
      if (
        this._offlineSamples >= (this._options.offlineConfirmations || 1) &&
        timestamp - this._firstOfflineAt >= holdMs
      ) {
        this._setState('offline');
      }
    }, remaining);
  }

  _clearOfflineTimer() {
    if (this._offlineTimer != null) {
      const clearTimeoutFn = this._options.clearTimeout || clearTimeout;
      clearTimeoutFn(this._offlineTimer);
      this._offlineTimer = null;
    }
  }

  _setState(next: NetworkState) {
    if (next === this._state) {
      return;
    }
    const previous = this._state;
    this._state = next;
    this._listeners.forEach(listener => listener(next, previous));
  }
}

export const createNetworkStateTracker = (options: NetworkStateOptions = {}) =>
  new NetworkStateTracker(options);
