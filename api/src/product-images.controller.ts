import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { diskStorage } from 'multer';
import { pool, transaction } from './db';
import { productImageStorage, safeOriginalFilename, StoredRendition, transcodeProductImage } from './product-images';
import { actor, resolveStore } from './security';
import { integer, Input, optionalText, uuid } from './validation';

const uploadInterceptor = FileInterceptor('image', {
  storage: diskStorage({
    destination: '/tmp',
    filename: (_request, _file, callback) => callback(null, `upload-${randomUUID()}`),
  }),
  limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 10 },
});

type ImageRow = {
  id: string;
  productId: string;
  variantId: string | null;
  originalFilename: string | null;
  altText: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  renditions: Array<{
    rendition: string;
    bucket: string;
    objectKey: string;
    mimeType: string;
    width: number;
    height: number;
    byteSize: string;
    checksumSha256: string;
  }>;
};

const imageSelect = `
  SELECT pm.id,pm.product_id AS "productId",pm.variant_id AS "variantId",
    pm.original_filename AS "originalFilename",pm.alt_text AS "altText",pm.position,
    pm.created_at AS "createdAt",pm.updated_at AS "updatedAt",
    COALESCE(jsonb_agg(jsonb_build_object(
      'rendition',r.rendition,'bucket',r.bucket,'objectKey',r.object_key,'mimeType',r.mime_type,
      'width',r.width,'height',r.height,'byteSize',r.byte_size::text,'checksumSha256',r.checksum_sha256
    ) ORDER BY CASE r.rendition WHEN 'thumbnail' THEN 1 WHEN 'full' THEN 2 ELSE 3 END)
      FILTER (WHERE r.id IS NOT NULL),'[]') AS renditions
  FROM catalog.product_media pm
  LEFT JOIN catalog.product_media_renditions r ON r.media_id=pm.id AND r.store_id=pm.store_id
`;

async function withUrls(image: ImageRow) {
  return {
    ...image,
    renditions: await Promise.all(image.renditions.map(async rendition => ({
      rendition: rendition.rendition,
      url: await productImageStorage.signedUrl(rendition.bucket, rendition.objectKey),
      mimeType: rendition.mimeType,
      width: rendition.width,
      height: rendition.height,
      byteSize: rendition.byteSize,
      checksumSha256: rendition.checksumSha256,
    }))),
  };
}

function multipartInteger(value: unknown, name: string, fallback: number) {
  if (value == null || value === '') return fallback;
  const parsed = Number(value);
  return integer(parsed, name, 0, 100_000);
}

@Controller('api/v1/admin/products/:productId/images')
@ApiTags('Product images')
@ApiBearerAuth('bearerAuth')
export class ProductImagesController {
  private async context(code: string | undefined, authorization: string | undefined) {
    const store = await resolveStore(code);
    await actor(authorization, store, ['owner', 'store_manager']);
    return store;
  }

  private async assertProduct(storeId: string, productId: string, variantId?: string | null) {
    const product = (await pool.query(`SELECT id FROM catalog.products WHERE id=$1 AND store_id=$2`, [productId, storeId])).rows[0];
    if (!product) throw new NotFoundException('Product not found');
    if (variantId) {
      const variant = (await pool.query(
        `SELECT id FROM catalog.product_variants WHERE id=$1 AND product_id=$2 AND store_id=$3`,
        [variantId, productId, storeId],
      )).rows[0];
      if (!variant) throw new BadRequestException('variantId does not belong to this product');
    }
  }

  private async image(storeId: string, productId: string, imageId: string) {
    const { rows: [image] } = await pool.query<ImageRow>(`${imageSelect}
      WHERE pm.id=$1 AND pm.product_id=$2 AND pm.store_id=$3 AND pm.media_type='image'
      GROUP BY pm.id`, [imageId, productId, storeId]);
    if (!image) throw new NotFoundException('Product image not found');
    return image;
  }

  @Get()
  async list(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('productId') productIdInput: string,
  ) {
    const store = await this.context(code, authorization);
    const productId = uuid(productIdInput, 'productId');
    await this.assertProduct(store.id, productId);
    const { rows } = await pool.query<ImageRow>(`${imageSelect}
      WHERE pm.product_id=$1 AND pm.store_id=$2 AND pm.media_type='image'
      GROUP BY pm.id ORDER BY pm.position,pm.id`, [productId, store.id]);
    return Promise.all(rows.map(withUrls));
  }

  @Get(':imageId')
  async get(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('productId') productIdInput: string,
    @Param('imageId') imageIdInput: string,
  ) {
    const store = await this.context(code, authorization);
    return withUrls(await this.image(store.id, uuid(productIdInput, 'productId'), uuid(imageIdInput, 'imageId')));
  }

  @Post()
  @UseInterceptors(uploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['image'], properties: {
    image: { type: 'string', format: 'binary' }, altText: { type: 'string', maxLength: 500 },
    position: { type: 'integer', minimum: 0 }, variantId: { type: 'string', format: 'uuid' },
  } } })
  async create(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('productId') productIdInput: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Input,
  ) {
    if (!file) throw new BadRequestException('image file is required');
    let store;
    let productId;
    let variantId;
    try {
      store = await this.context(code, authorization);
      productId = uuid(productIdInput, 'productId');
      variantId = body.variantId ? uuid(body.variantId, 'variantId') : null;
      await this.assertProduct(store.id, productId, variantId);
    } catch (error) {
      await rm(file.path, { force: true });
      throw error;
    }
    const imageId = randomUUID();
    const stored = await transcodeProductImage(file, renditions => productImageStorage.upload(store.code, productId, imageId, renditions));
    try {
      await transaction(async client => {
        const original = stored.find(item => item.rendition === 'original')!;
        await client.query(`
          INSERT INTO catalog.product_media(id,store_id,product_id,variant_id,media_type,uri,original_filename,alt_text,position)
          VALUES($1,$2,$3,$4,'image',$5,$6,$7,$8)
        `, [imageId, store.id, productId, variantId, `s3://${original.bucket}/${original.objectKey}`,
          safeOriginalFilename(file.originalname), optionalText(body.altText, 'altText', 500), multipartInteger(body.position, 'position', 0)]);
        await this.insertRenditions(client, store.id, imageId, stored);
      });
    } catch (error) {
      await productImageStorage.delete(stored);
      throw error;
    }
    return withUrls(await this.image(store.id, productId, imageId));
  }

  @Put(':imageId/content')
  @UseInterceptors(uploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['image'], properties: { image: { type: 'string', format: 'binary' } } } })
  async replace(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('productId') productIdInput: string,
    @Param('imageId') imageIdInput: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('image file is required');
    let store;
    let productId;
    let imageId;
    let previous;
    try {
      store = await this.context(code, authorization);
      productId = uuid(productIdInput, 'productId');
      imageId = uuid(imageIdInput, 'imageId');
      previous = await this.image(store.id, productId, imageId);
    } catch (error) {
      await rm(file.path, { force: true });
      throw error;
    }
    const stored = await transcodeProductImage(file, renditions => productImageStorage.upload(store.code, productId, imageId, renditions));
    try {
      await transaction(async client => {
        await client.query(`DELETE FROM catalog.product_media_renditions WHERE media_id=$1 AND store_id=$2`, [imageId, store.id]);
        await this.insertRenditions(client, store.id, imageId, stored);
        const original = stored.find(item => item.rendition === 'original')!;
        await client.query(`UPDATE catalog.product_media SET uri=$3,original_filename=$4 WHERE id=$1 AND store_id=$2`,
          [imageId, store.id, `s3://${original.bucket}/${original.objectKey}`, safeOriginalFilename(file.originalname)]);
      });
    } catch (error) {
      await productImageStorage.delete(stored);
      throw error;
    }
    await productImageStorage.delete(previous.renditions);
    return withUrls(await this.image(store.id, productId, imageId));
  }

  @Patch(':imageId')
  async updateMetadata(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('productId') productIdInput: string,
    @Param('imageId') imageIdInput: string,
    @Body() body: Input,
  ) {
    const store = await this.context(code, authorization);
    const productId = uuid(productIdInput, 'productId');
    const imageId = uuid(imageIdInput, 'imageId');
    await this.image(store.id, productId, imageId);
    const variantId = body.variantId === null || body.variantId === '' ? null
      : body.variantId === undefined ? undefined : uuid(body.variantId, 'variantId');
    if (variantId) await this.assertProduct(store.id, productId, variantId);
    const altText = body.altText === undefined ? undefined : optionalText(body.altText, 'altText', 500);
    const position = body.position === undefined ? undefined : integer(body.position, 'position', 0, 100_000);
    if (altText === undefined && position === undefined && variantId === undefined) {
      throw new BadRequestException('Provide altText, position, or variantId');
    }
    await pool.query(`UPDATE catalog.product_media SET
      alt_text=CASE WHEN $4::boolean THEN $5 ELSE alt_text END,
      position=COALESCE($6,position),variant_id=CASE WHEN $7::boolean THEN $8 ELSE variant_id END
      WHERE id=$1 AND product_id=$2 AND store_id=$3`,
    [imageId, productId, store.id, altText !== undefined, altText ?? null, position ?? null, variantId !== undefined, variantId ?? null]);
    return withUrls(await this.image(store.id, productId, imageId));
  }

  @Delete(':imageId')
  async delete(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('productId') productIdInput: string,
    @Param('imageId') imageIdInput: string,
  ) {
    const store = await this.context(code, authorization);
    const productId = uuid(productIdInput, 'productId');
    const imageId = uuid(imageIdInput, 'imageId');
    const image = await this.image(store.id, productId, imageId);
    await productImageStorage.delete(image.renditions);
    await pool.query(`DELETE FROM catalog.product_media WHERE id=$1 AND product_id=$2 AND store_id=$3`, [imageId, productId, store.id]);
    return { deleted: true, id: imageId };
  }

  private async insertRenditions(client: { query: (sql: string, values?: unknown[]) => Promise<unknown> }, storeId: string, imageId: string, stored: StoredRendition[]) {
    for (const item of stored) {
      await client.query(`
        INSERT INTO catalog.product_media_renditions(
          store_id,media_id,rendition,bucket,object_key,mime_type,width,height,byte_size,checksum_sha256
        ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      `, [storeId, imageId, item.rendition, item.bucket, item.objectKey, item.mimeType,
        item.width, item.height, item.byteSize, item.checksumSha256]);
    }
  }
}
