import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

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

export interface ObjectStorage {
  createUploadUrl(request: AssetUploadRequest): Promise<SignedAssetUrl>;
  createDownloadUrl(bucket: string, objectKey: string, expiresInSeconds?: number): Promise<SignedAssetUrl>;
  deleteObject(bucket: string, objectKey: string): Promise<boolean>;
}

/**
 * Keeps storage access behind one boundary. The S3/MinIO SDK can be plugged in
 * here without allowing routes or domain services to construct public URLs.
 */
export class S3CompatibleStorage implements ObjectStorage {
  private readonly provider = process.env.STORAGE_PROVIDER === 'minio' ? 'minio' : 's3' as const;
  private readonly bucket = process.env.STORAGE_BUCKET ?? 'longdao-assets';
  private client?: S3Client;

  async createUploadUrl(request: AssetUploadRequest): Promise<SignedAssetUrl> {
    const expiresIn = request.expiresInSeconds ?? 900;
    const client = this.getClient();
    const url = await getSignedUrl(client, new PutObjectCommand({
      Bucket: this.bucket,
      Key: request.objectKey,
      ContentType: request.mimeType,
    }), { expiresIn });
    return { url, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(), provider: this.provider, bucket: this.bucket, objectKey: request.objectKey };
  }

  async createDownloadUrl(bucket: string, objectKey: string, expiresInSeconds = 900): Promise<SignedAssetUrl> {
    const client = this.getClient();
    const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: objectKey }), { expiresIn: expiresInSeconds });
    return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(), provider: this.provider, bucket, objectKey };
  }

  async deleteObject(bucket: string, objectKey: string): Promise<boolean> {
    try {
      const client = this.getClient();
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
      return true;
    } catch {
      return false;
    }
  }

  private getClient() {
    if (!process.env.STORAGE_ACCESS_KEY || !process.env.STORAGE_SECRET_KEY) {
      throw new Error('STORAGE_CREDENTIALS_NOT_CONFIGURED');
    }
    this.client ??= new S3Client({
      region: process.env.STORAGE_REGION ?? 'us-east-1',
      endpoint: process.env.STORAGE_ENDPOINT || undefined,
      forcePathStyle: this.provider === 'minio',
      credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY, secretAccessKey: process.env.STORAGE_SECRET_KEY },
    });
    return this.client;
  }
}
