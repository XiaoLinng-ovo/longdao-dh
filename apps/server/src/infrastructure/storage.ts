import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, PutObjectCommand, S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { isManagedLocalStorage, withLocalStorageRecovery } from './local-storage.js';
import { addAbortSignal, Readable } from 'node:stream';
import { storageOperationError } from './storage-errors.js';

export type AssetType = 'image' | 'video' | 'audio' | 'document' | 'thumbnail';

export type AssetUploadRequest = {
  workspaceId: string;
  assetType: AssetType;
  mimeType: string;
  objectKey: string;
  expiresInSeconds?: number;
};

export type SignedAssetUrl = {
  url: string;
  expiresAt: string;
  provider: 's3' | 'minio';
  bucket: string;
  objectKey: string;
};

export type PutObjectRequest = {
  objectKey: string;
  body: Buffer | Uint8Array | string;
  mimeType: string;
  bucket?: string;
  cacheControl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export interface ObjectStorage {
  createUploadUrl(request: AssetUploadRequest): Promise<SignedAssetUrl>;
  createDownloadUrl(bucket: string, objectKey: string, expiresInSeconds?: number): Promise<SignedAssetUrl>;
  deleteObject(bucket: string, objectKey: string): Promise<boolean>;
  putObject(request: PutObjectRequest): Promise<{ bucket: string; objectKey: string; byteSize: number }>;
  ensureBucket(bucket?: string): Promise<string>;
  headObject(bucket: string, objectKey: string): Promise<boolean>;
}

/**
 * Keeps storage access behind one boundary. The S3/MinIO SDK can be plugged in
 * here without allowing routes or domain services to construct public URLs.
 */
export class S3CompatibleStorage implements ObjectStorage {
  private readonly provider = process.env.STORAGE_PROVIDER === 'minio' ? 'minio' : 's3' as const;
  private readonly bucket = process.env.STORAGE_BUCKET ?? 'longdao-assets';
  private client?: S3Client;
  private signingClient?: S3Client;

  get defaultBucket(): string {
    return this.bucket;
  }

  get storageProvider(): 's3' | 'minio' {
    return this.provider;
  }

  isConfigured(): boolean {
    return Boolean(process.env.STORAGE_ACCESS_KEY && process.env.STORAGE_SECRET_KEY);
  }

  async probeBucket(): Promise<void> {
    await this.getClient().send(new HeadBucketCommand({Bucket:this.bucket}),{abortSignal:AbortSignal.timeout(4500)});
  }

  async createUploadUrl(request: AssetUploadRequest): Promise<SignedAssetUrl> {
    const expiresIn = request.expiresInSeconds ?? 900;
    const client = this.getSigningClient();
    const url = await getSignedUrl(client, new PutObjectCommand({
      Bucket: this.bucket,
      Key: request.objectKey,
      ContentType: request.mimeType,
    }), { expiresIn });
    return { url, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(), provider: this.provider, bucket: this.bucket, objectKey: request.objectKey };
  }

  async createDownloadUrl(bucket: string, objectKey: string, expiresInSeconds = 900): Promise<SignedAssetUrl> {
    const client = this.getSigningClient();
    const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: objectKey }), { expiresIn: expiresInSeconds });
    return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(), provider: this.provider, bucket, objectKey };
  }

  async inspectObject(bucket: string, objectKey: string): Promise<{byteSize:number}|null> {
    try {
      const object = await this.getClient().send(new HeadObjectCommand({Bucket:bucket,Key:objectKey}), {abortSignal:AbortSignal.timeout(5000)});
      return {byteSize:object.ContentLength ?? -1};
    } catch (error) {
      if ((error as {$metadata?:{httpStatusCode?:number}}).$metadata?.httpStatusCode===404) return null;
      throw error;
    }
  }

  /** Stream authenticated previews without exposing private storage endpoints. */
  async openObject(bucket: string, objectKey: string, range?: string) {
    const object = await withLocalStorageRecovery(() => this.getClient().send(new GetObjectCommand({
      Bucket: bucket, Key: objectKey, Range: range,
    })));
    if (!(object.Body instanceof Readable)) throw new Error('STORAGE_BODY_UNAVAILABLE');
    return { body: object.Body, contentLength: object.ContentLength, contentRange: object.ContentRange };
  }

  /** Bounded reads for validating uploaded material; coordinates come from server-owned jobs. */
  async readObject(bucket: string, objectKey: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
    const object = await withLocalStorageRecovery(() => {
      signal?.throwIfAborted();
      return this.getClient().send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }), { abortSignal: signal ?? AbortSignal.timeout(15000) });
    });
    if (!object.Body || (object.ContentLength ?? 0) > maxBytes) throw new Error('文件为空或超过大小限制');
    const chunks: Buffer[] = []; let size = 0;
    try {
      if (signal && object.Body instanceof Readable) addAbortSignal(signal, object.Body);
      for await (const chunk of object.Body as AsyncIterable<Uint8Array>) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new Error('文件超过大小限制');
        chunks.push(Buffer.from(chunk));
      }
    } finally { (object.Body as { destroy?: () => void }).destroy?.(); }
    if (!size || (object.ContentLength !== undefined && size !== object.ContentLength)) throw new Error('上传文件为空或不完整');
    return Buffer.concat(chunks);
  }

  async deleteObject(bucket: string, objectKey: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const client = this.getClient();
      await withLocalStorageRecovery(() => {
        signal?.throwIfAborted();
        return client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }), { abortSignal: signal });
      });
      return true;
    } catch {
      return false;
    }
  }

  /** 服务端直传：生成 Worker 用它把真实渲染产物写入对象存储。 */
  async putObject(request: PutObjectRequest): Promise<{ bucket: string; objectKey: string; byteSize: number }> {
    const bucket = request.bucket ?? this.bucket;
    const client = this.getClient();
    const body = request.body;
    try { await withLocalStorageRecovery(() => {
      request.signal?.throwIfAborted();
      return client.send(new PutObjectCommand({
        Bucket: bucket, Key: request.objectKey, Body: body, ContentType: request.mimeType, CacheControl: request.cacheControl,
      }), { abortSignal: request.signal ?? (request.timeoutMs ? AbortSignal.timeout(request.timeoutMs) : undefined) });
    }); } catch (error) { throw storageOperationError(error); }
    const byteSize = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
    return { bucket, objectKey: request.objectKey, byteSize };
  }

  /** 判断对象是否真实存在，避免为失效的历史对象签发 404 预览链接。 */
  async headObject(bucket: string, objectKey: string, signal?: AbortSignal): Promise<boolean> {
    try {
      return await this.checkObject(bucket, objectKey, signal);
    } catch {
      return false;
    }
  }

  /** Authentication and network failures must not be confused with missing objects. */
  async checkObject(bucket: string, objectKey: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await withLocalStorageRecovery(() => {
        signal?.throwIfAborted();
        return this.getClient().send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }), { abortSignal: signal });
      });
      return true;
    } catch (error) {
      const failure = error as { $metadata?: { httpStatusCode?: number } };
      if (failure.$metadata?.httpStatusCode === 404) return false;
      throw error;
    }
  }

  async ensureBucket(bucket = this.bucket, signal?: AbortSignal): Promise<string> {
    const client = this.getClient();
    try {
      await withLocalStorageRecovery(() => {
        signal?.throwIfAborted();
        return client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: signal });
      });
      return bucket;
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error;
      try {
        await withLocalStorageRecovery(() => {
          signal?.throwIfAborted();
          return client.send(new CreateBucketCommand({ Bucket: bucket }), { abortSignal: signal });
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
      }
      return bucket;
    }
  }

  private getClient() {
    return this.client ??= this.createClient(process.env.STORAGE_ENDPOINT || undefined);
  }

  private getSigningClient() {
    const endpoint = process.env.STORAGE_PUBLIC_ENDPOINT?.trim() || process.env.STORAGE_ENDPOINT || undefined;
    return this.signingClient ??= this.createClient(endpoint, true);
  }

  private createClient(endpoint?: string, presigning = false) {
    if (!process.env.STORAGE_ACCESS_KEY || !process.env.STORAGE_SECRET_KEY) {
      throw new Error('STORAGE_CREDENTIALS_NOT_CONFIGURED');
    }
    return new S3Client({
      ...(isManagedLocalStorage() ? { maxAttempts: 2, requestHandler: { connectionTimeout: 3000, socketTimeout: 30000 } } : {}),
      // The caller supplies the bytes after signing, so no payload checksum is available here.
      ...(presigning ? { requestChecksumCalculation: 'WHEN_REQUIRED' as const } : {}),
      region: process.env.STORAGE_REGION ?? 'us-east-1',
      endpoint,
      forcePathStyle: this.provider === 'minio',
      credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY, secretAccessKey: process.env.STORAGE_SECRET_KEY },
    });
  }
}

let sharedStorage: S3CompatibleStorage | undefined;

export function getObjectStorage(): S3CompatibleStorage {
  sharedStorage ??= new S3CompatibleStorage();
  return sharedStorage;
}
