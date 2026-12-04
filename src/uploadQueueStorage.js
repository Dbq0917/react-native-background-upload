// @flow

export type UploadQueueStorage = {
  load: () => Promise<?string>,
  save: (state: string) => Promise<void>,
};

export const createMemoryUploadQueueStorage = (): UploadQueueStorage => {
  let state = null;
  return {
    load: () => Promise.resolve(state),
    save: nextState => {
      state = nextState;
      return Promise.resolve();
    },
  };
};

/**
 * Stores the queue through the native module so it survives a process kill.
 * The native methods are optional to keep the queue usable in tests and on
 * older native builds; without them the queue still runs, but only in memory.
 */
export const createNativeUploadQueueStorage = (
  nativeModule: Object,
): UploadQueueStorage => ({
  load: () => {
    if (typeof nativeModule.getUploadQueueState !== 'function') {
      return Promise.resolve(null);
    }
    return Promise.resolve(nativeModule.getUploadQueueState()).catch(
      () => null,
    );
  },
  save: state => {
    if (typeof nativeModule.setUploadQueueState !== 'function') {
      return Promise.resolve();
    }
    return Promise.resolve(nativeModule.setUploadQueueState(state)).then(
      () => undefined,
    );
  },
});
