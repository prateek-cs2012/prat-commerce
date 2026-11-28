import { Controller, Get, Headers, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { pool } from './db';
import { resolveStore } from './security';
import { integer, oneOf, slug } from './validation';
import { productImageStorage } from './product-images';

@Controller('api/v1')
@ApiTags('Storefront')
export class StorefrontController {
  @Get('health')
  async health() {
    const { rows: [migration] } = await pool.query(`SELECT version FROM core.schema_migrations ORDER BY applied_at DESC LIMIT 1`);
    return { status: 'ok', database: 'ok', schemaVersion: migration?.version ?? null };
  }

  @Get('store')
  async store(@Headers('x-store-code') code?: string) {
    const store = await resolveStore(code);
    const { rows: settings } = await pool.query(`
      SELECT namespace,key,value FROM core.store_settings WHERE store_id=$1 AND is_public ORDER BY namespace,key
    `, [store.id]);
    return { ...store, settings };
  }

  @Get('store/features')
  async features(@Headers('x-store-code') code?: string) {
    const store = await resolveStore(code);
    return (await pool.query(`
      SELECT fd.key,fd.name,fd.description,COALESCE(sf.enabled,(fd.default_value='true'::jsonb)) AS enabled,
        COALESCE(sf.value,fd.default_value) AS value
      FROM core.feature_definitions fd LEFT JOIN core.store_features sf
        ON sf.feature_key=fd.key AND sf.store_id=$1 ORDER BY fd.key
    `, [store.id])).rows;
  }

  @Get('store/theme')
  async theme(@Headers('x-store-code') code?: string) {
    const store = await resolveStore(code);
    const { rows: [theme] } = await pool.query(`
      SELECT t.id,t.code,t.name,t.version,
        COALESCE((SELECT jsonb_object_agg(tt.token_key,tt.value) FROM core.theme_tokens tt WHERE tt.theme_id=t.id),'{}') AS tokens,
        COALESCE((SELECT jsonb_object_agg(ta.asset_key,jsonb_build_object('type',ta.asset_type,'uri',ta.uri,'altText',ta.alt_text))
          FROM core.theme_assets ta WHERE ta.theme_id=t.id),'{}') AS assets
      FROM core.themes t WHERE t.store_id=$1 AND t.is_active
    `, [store.id]);
    return theme ?? null;
  }

  @Get('content')
  async content(
    @Headers('x-store-code') code?: string,
    @Query('prefix') prefix = '',
    @Query('locale') locale?: string,
    @Query('channel') channel = 'web',
  ) {
    const store = await resolveStore(code);
    const selectedChannel = oneOf(channel, 'channel', ['web', 'mobile', 'all'] as const);
    return (await pool.query(`
      SELECT content_key AS key,content_type AS type,value,locale,channel
      FROM core.content_entries
      WHERE store_id=$1 AND status='published' AND locale=$2 AND channel IN ('all',$3)
        AND content_key LIKE $4
      ORDER BY content_key,channel
    `, [store.id, locale || store.default_locale, selectedChannel, `${prefix}%`])).rows;
  }

  @Get('categories')
  async categories(@Headers('x-store-code') code?: string) {
    const store = await resolveStore(code);
    return (await pool.query(`
      SELECT id,parent_id AS "parentId",name,slug,description,image_uri AS "imageUri",position
      FROM catalog.categories WHERE store_id=$1 AND status='active' ORDER BY position,name
    `, [store.id])).rows;
  }

  @Get('products')
  async products(
    @Headers('x-store-code') code?: string,
    @Query('query') query = '',
    @Query('category') category = '',
    @Query('limit') limitInput = '24',
    @Query('offset') offsetInput = '0',
  ) {
    const store = await resolveStore(code);
    const limit = integer(Number(limitInput), 'limit', 1, 100);
    const offset = integer(Number(offsetInput), 'offset', 0, 100000);
    const result = await pool.query(`
      SELECT p.id,p.name,p.slug,p.short_description AS "shortDescription",b.name AS brand,
        c.name AS category,c.slug AS "categorySlug",v.id AS "defaultVariantId",v.sku,v.title AS "variantTitle",
        pr.amount_minor AS "priceMinor",pr.compare_at_minor AS "compareAtMinor",pl.currency,
        COALESCE(st.available,0)::integer AS available,
        image.uri AS "imageUri",image.bucket AS "imageBucket",image.object_key AS "imageObjectKey"
      FROM catalog.products p
      LEFT JOIN catalog.brands b ON b.id=p.brand_id
      LEFT JOIN LATERAL (SELECT pc.category_id FROM catalog.product_categories pc WHERE pc.product_id=p.id ORDER BY pc.is_primary DESC LIMIT 1) pc ON true
      LEFT JOIN catalog.categories c ON c.id=pc.category_id
      JOIN catalog.product_variants v ON v.product_id=p.id AND v.status='active' AND v.is_default
      JOIN pricing.price_lists pl ON pl.store_id=p.store_id AND pl.is_default AND pl.currency=$2
      JOIN pricing.variant_prices pr ON pr.price_list_id=pl.id AND pr.variant_id=v.id
      LEFT JOIN LATERAL (SELECT sum(sl.available)::integer AS available FROM inventory.stock_levels sl WHERE sl.variant_id=v.id) st ON true
      LEFT JOIN LATERAL (
        SELECT pm.uri,r.bucket,r.object_key FROM catalog.product_media pm
        LEFT JOIN catalog.product_media_renditions r ON r.media_id=pm.id AND r.rendition='thumbnail'
        WHERE pm.product_id=p.id AND pm.media_type='image' ORDER BY pm.position LIMIT 1
      ) image ON true
      WHERE p.store_id=$1 AND p.status='active'
        AND ($3='' OR to_tsvector('simple',p.name || ' ' || coalesce(p.description,'')) @@ plainto_tsquery('simple',$3))
        AND ($4='' OR c.slug=$4)
      ORDER BY p.published_at DESC NULLS LAST,p.name LIMIT $5 OFFSET $6
    `, [store.id, store.default_currency, query.trim(), category.trim(), limit, offset]);
    const items = await Promise.all(result.rows.map(async ({ imageBucket, imageObjectKey, ...item }) => ({
      ...item,
      imageUri: imageBucket && imageObjectKey
        ? await productImageStorage.signedUrl(imageBucket, imageObjectKey)
        : item.imageUri,
    })));
    return { items, limit, offset };
  }

  @Get('products/:slug')
  async product(@Headers('x-store-code') code: string | undefined, @Param('slug') slugInput: string) {
    const store = await resolveStore(code);
    const productSlug = slug(slugInput);
    const { rows: [product] } = await pool.query(`
      SELECT p.id,p.name,p.slug,p.short_description AS "shortDescription",p.description,p.seo_title AS "seoTitle",
        b.name AS brand,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'slug',c.slug) ORDER BY pc.is_primary DESC,c.name)
          FROM catalog.product_categories pc JOIN catalog.categories c ON c.id=pc.category_id WHERE pc.product_id=p.id),'[]') AS categories,
        COALESCE((SELECT jsonb_object_agg(ad.code,pav.value) FROM catalog.product_attribute_values pav
          JOIN catalog.attribute_definitions ad ON ad.id=pav.attribute_id WHERE pav.product_id=p.id),'{}') AS attributes,
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id',pm.id,'type',pm.media_type,'uri',pm.uri,'altText',pm.alt_text,'position',pm.position,
          'renditions',COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'rendition',r.rendition,'bucket',r.bucket,'objectKey',r.object_key,'mimeType',r.mime_type,
            'width',r.width,'height',r.height,'byteSize',r.byte_size::text
          ) ORDER BY CASE r.rendition WHEN 'thumbnail' THEN 1 WHEN 'full' THEN 2 ELSE 3 END)
            FROM catalog.product_media_renditions r WHERE r.media_id=pm.id),'[]')) ORDER BY pm.position)
          FROM catalog.product_media pm WHERE pm.product_id=p.id),'[]') AS media,
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id',v.id,'sku',v.sku,'title',v.title,'barcode',v.barcode,'isDefault',v.is_default,
          'priceMinor',vp.amount_minor,'compareAtMinor',vp.compare_at_minor,'currency',pl.currency,
          'available',COALESCE((SELECT sum(sl.available) FROM inventory.stock_levels sl WHERE sl.variant_id=v.id),0),
          'options',COALESCE((SELECT jsonb_object_agg(od.code,ov.label) FROM catalog.variant_option_values vov
            JOIN catalog.option_definitions od ON od.id=vov.option_id JOIN catalog.option_values ov ON ov.id=vov.option_value_id
            WHERE vov.variant_id=v.id),'{}')) ORDER BY v.is_default DESC,v.title)
          FROM catalog.product_variants v JOIN pricing.price_lists pl ON pl.store_id=v.store_id AND pl.is_default AND pl.currency=$3
          JOIN pricing.variant_prices vp ON vp.price_list_id=pl.id AND vp.variant_id=v.id
          WHERE v.product_id=p.id AND v.status='active'),'[]') AS variants
      FROM catalog.products p LEFT JOIN catalog.brands b ON b.id=p.brand_id
      WHERE p.store_id=$1 AND p.slug=$2 AND p.status='active'
    `, [store.id, productSlug, store.default_currency]);
    if (!product) throw new NotFoundException('Product not found');
    product.media = await Promise.all(product.media.map(async (media: { uri?: string; renditions?: Array<Record<string, unknown>> }) => {
      const renditions = await Promise.all((media.renditions ?? []).map(async rendition => {
        const { bucket, objectKey, ...details } = rendition;
        return {
          ...details,
          url: await productImageStorage.signedUrl(String(bucket), String(objectKey)),
        };
      }));
      const full = renditions.find(rendition => (rendition as Record<string, unknown>).rendition === 'full');
      return { ...media, uri: full?.url ?? media.uri, renditions };
    }));
    return product;
  }
}
