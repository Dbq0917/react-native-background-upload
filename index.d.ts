declare module "react-native-background-upload" {
    import type { EventSubscription } from 'react-native';

    export interface EventData {
        id: string;
    }

    export interface ProgressData extends EventData {
        progress: number
    }

    export interface ErrorData extends EventData {
        error: string
    }

    export interface CompletedData extends EventData {

        responseCode: number
        responseBody: string
    }
    export type FileInfo = {
        name: string
        exists: boolean
        size?: number
        extension?: string
        mimeType?: string
    }


    export type NotificationOptions = {
        /**
         * Enable or diasable notifications. Works only on Android version < 8.0 Oreo. On Android versions >= 8.0 Oreo is required by Google's policy to display a notification when a background service run  { enabled: true }
         */
        enabled: boolean
        /**
         * Autoclear notification on complete  { autoclear: true }
         */
        autoClear: boolean
        /**
         * Sets android notificaion channel  { notificationChannel: "My-Upload-Service" }
         */
        notificationChannel: string
        /**
         * Sets whether or not to enable the notification sound when the upload gets completed with success or error   { enableRingTone: true }
         */
        enableRingTone: boolean
        /**
         * Sets notification progress title  { onProgressTitle: "Uploading" }
         */
        onProgressTitle: string
        /**
         * Sets notification progress message  { onProgressMessage: "Uploading new video" }
         */
        onProgressMessage: string
        /**
         * Sets notification complete title  { onCompleteTitle: "Upload finished" }
         */
        onCompleteTitle: string
        /**
         * Sets notification complete message  { onCompleteMessage: "Your video has been uploaded" }
         */
        onCompleteMessage: string
        /**
         * Sets notification error title   { onErrorTitle: "Upload error" }
         */
        onErrorTitle: string
        /**
         * Sets notification error message   { onErrorMessage: "An error occured while uploading a video" }
         */
        onErrorMessage: string
        /**
         * Sets notification cancelled title   { onCancelledTitle: "Upload cancelled" }
         */
        onCancelledTitle: string
        /**
         * Sets notification cancelled message   { onCancelledMessage: "Video upload was cancelled" }
         */
        onCancelledMessage: string
    }

    export interface UploadOptions {
        url: string;
        path: string;
        type?: 'raw' | 'multipart';
        method?: 'POST' | 'GET' | 'PUT' | 'PATCH' | 'DELETE';
        customUploadId?: string;
        /**
         * Stable queue identity. Re-submitting the same key updates the
         * already queued upload in place and preserves its queue position.
         */
        queueKey?: string;
        /** Number of retries after the first attempt. Default 2. */
        maxRetries?: number;
        headers?: {
            [index: string]: string
        };
        // Android notification settings
        notification?: Partial<NotificationOptions>
        /**
         * AppGroup defined in XCode for extensions. Necessary when trying to upload things via this library
         * in the context of ShareExtension.
         */
        appGroup?: string;
        // Necessary only for multipart type upload
        field?: string
    }

    export interface MultipartUploadOptions extends UploadOptions {
        type: 'multipart'
        field: string
        parameters?: {
            [index: string]: string
        }
    }

    type uploadId = string

    export type UploadQueueStatus =
        | 'pending'
        | 'active'
        | 'retryWait'
        | 'failed'

    export interface PendingUpload {
        key: string
        sequence: number
        uploadId: uploadId
        options: UploadOptions | MultipartUploadOptions
        status: UploadQueueStatus
        attempts: number
        notBefore: number | null
        lastError: string | null
    }

    export type NetworkState = 'online' | 'offline'

    export interface UploadQueueHandle {
        enqueue(options: UploadOptions | MultipartUploadOptions): Promise<uploadId>
        cancelUpload(uploadId: uploadId): Promise<boolean>
        getPendingUploads(): Promise<PendingUpload[]>
        getConfirmedThrough(): Promise<number>
        getNetworkState(): NetworkState
        setNetworkStatus(isConnected: boolean): void
        resume(): Promise<void>
        dispose(): void
    }

    export type UploadListenerEvent = 'progress' | 'error' | 'completed' | 'cancelled'


    export default class Upload {
        static startUpload(options: UploadOptions | MultipartUploadOptions): Promise<uploadId>
        static startUploadNow(options: UploadOptions | MultipartUploadOptions): Promise<uploadId>
        static addListener(event: 'progress', uploadId: uploadId | null, callback: (data: ProgressData ) => void): EventSubscription
        static addListener(event: 'error', uploadId: uploadId | null, callback: (data: ErrorData) => void): EventSubscription
        static addListener(event: 'completed', uploadId: uploadId | null, callback: (data: CompletedData) => void): EventSubscription
        static addListener(event: 'cancelled', uploadId: uploadId | null, callback: (data: EventData) => void): EventSubscription
        static getFileInfo(path: string): Promise<FileInfo>
        static cancelUpload(uploadId: uploadId): Promise<boolean>
        static getPendingUploads(): Promise<PendingUpload[]>
        static setNetworkStatus(isConnected: boolean): void
        static getNetworkState(): NetworkState
        static resumeUploadQueue(): Promise<void>
        static getUploadQueue(): UploadQueueHandle
    }

    export function startUpload(options: UploadOptions | MultipartUploadOptions): Promise<uploadId>
    export function startUploadNow(options: UploadOptions | MultipartUploadOptions): Promise<uploadId>
    export function cancelUpload(uploadId: uploadId): Promise<boolean>
    export function addListener(event: 'progress', uploadId: uploadId | null, callback: (data: ProgressData) => void): EventSubscription
    export function addListener(event: 'error', uploadId: uploadId | null, callback: (data: ErrorData) => void): EventSubscription
    export function addListener(event: 'completed', uploadId: uploadId | null, callback: (data: CompletedData) => void): EventSubscription
    export function addListener(event: 'cancelled', uploadId: uploadId | null, callback: (data: EventData) => void): EventSubscription
    export function getFileInfo(path: string): Promise<FileInfo>
    export function getPendingUploads(): Promise<PendingUpload[]>
    export function setNetworkStatus(isConnected: boolean): void
    export function getNetworkState(): NetworkState
    export function resumeUploadQueue(): Promise<void>
    export function getUploadQueue(): UploadQueueHandle

}
