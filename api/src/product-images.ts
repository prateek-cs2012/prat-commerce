import { BadRequestException, InternalServerErrorException, ServiceUnavailableException } from '@nestjs/common';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  ServerSideEncryption,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX_DIMENSION = 12_000;
const MAX_PIXELS = 40_000_000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export type RenditionName = 'original' | 'thumbnail' | 'full';

export type PreparedRendition = {
  rendition: RenditionName;
  path: string;
  width: number;
  height: number;
  byteSize: number;
  checksumSha256: string;
  mimeType: 'image/webp';
};

export type StoredRendition = PreparedRendition & {
  bucket: string;
  objectKey: string;
};

type StoredObject = { bucket: string; objectKey: string };

function integerEnvironment(name: string, fallback: number, minimum: number, maximum: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

async function dimension(path: string, field: 'width' | 'height'): Promise<number> {
  try {
    const { stdout } = await run('vipsheader', ['-f', field, path], { timeout: 10_000, maxBuffer: 1024 });
    const value = Number(stdout.trim());
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('invalid dimension');
    return value;
  } catch {
    throw new BadRequestException('The uploaded file is not a readable supported image');
  }
}

async function metadata(path: string, rendition: RenditionName): Promise<PreparedRendition> {
  const [width, height, info, bytes] = await Promise.all([
    dimension(path, 'width'),
    dimension(path, 'height'),
    stat(path),
    readFile(path),
  ]);
  return {
    rendition,
    path,
    width,
    height,
    byteSize: info.size,
    checksumSha256: createHash('sha256').update(bytes).digest('hex'),
    mimeType: 'image/webp',
  };
}

export async function transcodeProductImage(
  file: Express.Multer.File,
  operation: (renditions: PreparedRendition[]) => Promise<StoredRendition[]>,
): Promise<StoredRendition[]> {
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    throw new BadRequestException('Only JPEG, PNG, and WebP images are accepted');
  }
  const workingDirectory = await mkdtemp(join(tmpdir(), 'product-image-'));
  const original = join(workingDirectory, 'original.webp');
  const thumbnail = join(workingDirectory, 'thumbnail.webp');
  const full = join(workingDirectory, 'full.webp');
  try {
    const [sourceWidth, sourceHeight] = await Promise.all([dimension(file.path, 'width'), dimension(file.path, 'height')]);
    if (sourceWidth > MAX_DIMENSION || sourceHeight > MAX_DIMENSION || sourceWidth * sourceHeight > MAX_PIXELS) {
      throw new BadRequestException(`Image dimensions exceed the ${MAX_DIMENSION}px / 40 megapixel safety limit`);
    }

    // libvips performs decoding, EXIF orientation, colour conversion, metadata stripping,
    // and resizing in separate OS processes. Node never decodes image pixels.
    await run('vips', ['autorot', file.path, `${original}[Q=90,strip]`], { timeout: 30_000, maxBuffer: 64 * 1024 });
    await Promise.all([
      run('vipsthumbnail', [file.path, '--size', '480x480', '--autorotate', '--export-profile', 'srgb', '-o', `${thumbnail}[Q=82,strip]`], { timeout: 30_000, maxBuffer: 64 * 1024 }),
      run('vipsthumbnail', [file.path, '--size', '2000x2000', '--autorotate', '--export-profile', 'srgb', '-o', `${full}[Q=88,strip]`], { timeout: 30_000, maxBuffer: 64 * 1024 }),
    ]);
    return operation(await Promise.all([
      metadata(original, 'original'),
      metadata(thumbnail, 'thumbnail'),
      metadata(full, 'full'),
    ]));
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('Image transcoding failed');
  } finally {
    await Promise.allSettled([rm(file.path, { force: true }), rm(workingDirectory, { recursive: true, force: true })]);
  }
}

export class ProductImageStorage {
  private client?: S3Client;

  private configuration() {
    const bucket = process.env.S3_BUCKET?.trim();
    if (!bucket) throw new ServiceUnavailableException('Product image storage is not configured');
    const endpoint = process.env.S3_ENDPOINT?.trim();
    this.client ??= new S3Client({
      region: process.env.AWS_REGION || 'ap-south-1',
      ...(endpoint ? { endpoint } : {}),
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    });
    return { bucket, client: this.client };
  }

  async upload(storeCode: string, productId: string, imageId: string, renditions: PreparedRendition[]) {
    const { bucket, client } = this.configuration();
    const generation = randomUUID();
    const uploaded: StoredRendition[] = [];
    try {
      for (const item of renditions) {
        const objectKey = `stores/${storeCode}/products/${productId}/images/${imageId}/${generation}/${item.rendition}.webp`;
        const kmsKeyId = process.env.S3_KMS_KEY_ID?.trim();
        await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: createReadStream(item.path),
          ContentType: item.mimeType,
          ContentDisposition: 'inline',
          CacheControl: 'public, max-age=31536000, immutable',
          ServerSideEncryption: kmsKeyId ? ServerSideEncryption.aws_kms : ServerSideEncryption.AES256,
          ...(kmsKeyId ? { SSEKMSKeyId: kmsKeyId } : {}),
          Metadata: {
            'store-code': storeCode,
            'product-id': productId,
            'image-id': imageId,
            rendition: item.rendition,
            'sha256': item.checksumSha256,
          },
        }));
        uploaded.push({ ...item, bucket, objectKey });
      }
      return uploaded;
    } catch (error) {
      await this.delete(uploaded);
      throw new InternalServerErrorException('Could not store product image');
    }
  }

  async delete(objects: StoredObject[]) {
    if (!objects.length) return;
    const { client } = this.configuration();
    const byBucket = new Map<string, string[]>();
    for (const object of objects) byBucket.set(object.bucket, [...(byBucket.get(object.bucket) ?? []), object.objectKey]);
    for (const [bucket, keys] of byBucket) {
      await client.send(new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Quiet: true, Objects: keys.map(Key => ({ Key })) },
      }));
    }
  }

  async signedUrl(bucket: string, objectKey: string) {
    const { client } = this.configuration();
    return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: objectKey }), {
      expiresIn: integerEnvironment('S3_SIGNED_URL_TTL_SECONDS', 900, 60, 86_400),
    });
  }
}

export function safeOriginalFilename(filename: string) {
  return basename(filename).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 255) || 'image';
}

export const productImageStorage = new ProductImageStorage();
