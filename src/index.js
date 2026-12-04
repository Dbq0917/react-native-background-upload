// @flow
/**
 * Handles HTTP background file uploads from an iOS or Android device.
 */
import { NativeModules, DeviceEventEmitter } from 'react-native';
import { createUploadQueue } from './uploadQueue';
import { createNativeUploadQueueStorage } from './uploadQueueStorage';

export type UploadEvent = 'progress' | 'error' | 'completed' | 'cancelled';

export type NotificationArgs = {
  enabled: boolean,
};

export type StartUploadArgs = {
  url: string,
  path: string,
  method?: 'PUT' | 'POST',
  // Optional, because raw is default
  type?: 'raw' | 'multipart',
  // This option is needed for multipart type
  field?: string,
  customUploadId?: string,
  queueKey?: string,
  maxRetries?: number,
  // parameters are supported only in multipart type
  parameters?: { [string]: string },
  headers?: Object,
  notification?: NotificationArgs,
};

const NativeModule =
  NativeModules.VydiaRNFileUploader || NativeModules.RNFileUploader; // iOS is VydiaRNFileUploader and Android is RNFileUploader
const eventPrefix = 'RNFileUploader-';

// for IOS, register event listeners or else they don't fire on DeviceEventEmitter
if (NativeModules.VydiaRNFileUploader) {
  NativeModule.addListener(eventPrefix + 'progress');
  NativeModule.addListener(eventPrefix + 'error');
  NativeModule.addListener(eventPrefix + 'cancelled');
  NativeModule.addListener(eventPrefix + 'completed');
}

const uploadQueue = createUploadQueue({
  startUpload: options => NativeModule.startUpload(options),
  cancelUpload: uploadId => NativeModule.cancelUpload(uploadId),
  storage: createNativeUploadQueueStorage(NativeModule),
  networkProvider:
    typeof NativeModule.getNetworkStatus === 'function'
      ? () => NativeModule.getNetworkStatus()
      : undefined,
});

['progress', 'error', 'cancelled', 'completed'].forEach(eventType => {
  DeviceEventEmitter.addListener(eventPrefix + eventType, data => {
    uploadQueue.handleUploadEvent(eventType, data).catch(() => {});
  });
});

uploadQueue.restore().catch(() => {});

/*
Gets file information for the path specified.
Example valid path is:
  Android: '/storage/extSdCard/DCIM/Camera/20161116_074726.mp4'
  iOS: 'file:///var/mobile/Containers/Data/Application/3C8A0EFB-A316-45C0-A30A-761BF8CCF2F8/tmp/trim.A5F76017-14E9-4890-907E-36A045AF9436.MOV;

Returns an object:
  If the file exists: {extension: "mp4", size: "3804316", exists: true, mimeType: "video/mp4", name: "20161116_074726.mp4"}
  If the file doesn't exist: {exists: false} and might possibly include name or extension

The promise should never be rejected.
*/
export const getFileInfo = (path: string): Promise<Object> => {
  return NativeModule.getFileInfo(path).then(data => {
    if (data.size) {
      // size comes back as a string on android so we convert it here.  if it's already a number this won't hurt anything
      data.size = +data.size;
    }
    return data;
  });
};

/*
Adds an upload to the persistent upload queue.
Options object:
{
  url: string.  url to post to.
  path: string.  path to the file on the device
  headers: hash of name/value header pairs
  method: HTTP method to use.  Default is "POST"
  notification: hash for customizing tray notifiaction
    enabled: boolean to enable/disabled notifications, true by default.
}

Returns a promise with the string ID of the upload. Uploads are started in
submission order and the returned ID is stable across retries and restores.
Re-submitting an upload with the same queue key updates its options in place.

It is recommended to add listeners in the .then of this promise.

*/
export const startUpload = (options: StartUploadArgs): Promise<string> =>
  uploadQueue.enqueue(options);

/*
Starts an upload directly, bypassing the persistent queue.
*/
export const startUploadNow = (options: StartUploadArgs): Promise<string> =>
  NativeModule.startUpload(options);

/*
Cancels active upload by string ID of the upload.

Upload ID is returned in a promise after a call to startUpload method,
use it to cancel started upload.

Event "cancelled" will be fired when upload is cancelled.

Returns a promise with boolean true if operation was successfully completed.
Will reject if there was an internal error or ID format is invalid.

*/
export const cancelUpload = (cancelUploadId: string): Promise<boolean> => {
  if (typeof cancelUploadId !== 'string') {
    return Promise.reject(new Error('Upload ID must be a string'));
  }
  return uploadQueue.cancelUpload(cancelUploadId).then(cancelledByQueue => {
    if (cancelledByQueue) {
      return true;
    }
    return NativeModule.cancelUpload(cancelUploadId);
  });
};

/*
Listens for the given event on the given upload ID (resolved from startUpload).
If you don't supply a value for uploadId, the event will fire for all uploads.
Events (id is always the upload ID):
  progress - { id: string, progress: int (0-100) }
  error - { id: string, error: string }
  cancelled - { id: string, error: string }
  completed - { id: string }
*/
export const addListener = (
  eventType: UploadEvent,
  uploadId: string,
  listener: Function,
) => {
  return DeviceEventEmitter.addListener(eventPrefix + eventType, data => {
    if (!uploadId || !data || !data.id || data.id === uploadId) {
      listener(data);
    }
  });
};

/*
Returns the current pending queue, including uploads waiting for a retry.
*/
export const getPendingUploads = (): Promise<Array<Object>> =>
  uploadQueue.getPendingUploads();

/*
Reports connectivity from the host application. This is optional when the
native network status method is available. Offline is only accepted after the
configured confirmation count and hold window.
*/
export const setNetworkStatus = (isConnected: boolean) => {
  uploadQueue.setNetworkStatus(isConnected);
};

export const getNetworkState = () => uploadQueue.getNetworkState();

/*
Restores persisted uploads and immediately schedules the next one.
*/
export const resumeUploadQueue = (): Promise<void> => uploadQueue.resume();

export const getUploadQueue = () => uploadQueue;

export default {
  startUpload,
  startUploadNow,
  cancelUpload,
  addListener,
  getFileInfo,
  getPendingUploads,
  setNetworkStatus,
  getNetworkState,
  resumeUploadQueue,
  getUploadQueue,
};
