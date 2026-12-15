import { createHash } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AdminRoleGuard, InternalGatewayGuard } from '@toyhourse/service-kit';
import { CatalogService } from './catalog.service.js';

@Controller('api')
@UseGuards(InternalGatewayGuard)
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  // ── Public Catalog Endpoints ──────────────────────────────────────────────

  @Get('products')
  async listProducts(@Query() query: Record<string, string | undefined>) {
    const res = await this.catalog.listProducts(query);
    return {
      success: true,
      data: res.products,
      meta: {
        page: res.page,
        limit: res.limit,
        total: res.total,
        totalPages: res.totalPages,
      },
    };
  }

  @Get('products/last-updated')
  async lastUpdated() {
    return this.catalog.getLastUpdatedTimestamp();
  }

  @Get('products/:id')
  async getProduct(@Param('id') id: string) {
    const product = await this.catalog.getProductByIdOrSlug(id);
    return { success: true, data: product };
  }

  @Get('store/products')
  async listStoreProducts(@Query() query: Record<string, string | undefined>) {
    const res = await this.catalog.listProducts({ ...query, limit: query.limit || '50' });
    return { products: res.products };
  }

  @Get('store/products/:slug')
  async getStoreProduct(@Param('slug') slug: string) {
    const product = await this.catalog.getProductByIdOrSlug(slug);
    return { product };
  }

  @Get('v1/products')
  async listV1Products(
    @Query() query: Record<string, string | undefined>,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const res = await this.catalog.listProducts(query);
    const payload = {
      data: res.products,
      meta: {
        page: res.page,
        limit: res.limit,
        total: res.total,
        totalPages: res.totalPages,
      },
      error: null,
    };
    const etag = `"${createHash('md5').update(JSON.stringify(payload)).digest('hex')}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    if (ifNoneMatch === etag) {
      reply.status(304).send();
      return;
    }
    return payload;
  }

  @Get('v1/products/:slug')
  async getV1Product(
    @Param('slug') slug: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply
  ) {
    const product = await this.catalog.getProductByIdOrSlug(slug);
    const payload = { data: product, error: null };
    const etag = `"${createHash('md5').update(JSON.stringify(product)).digest('hex')}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    if (ifNoneMatch === etag) {
      reply.status(304).send();
      return;
    }
    return payload;
  }

  @Get('categories')
  async listCategories() {
    return { success: true, data: await this.catalog.listCategories() };
  }

  @Get('store/categories')
  async listStoreCategories() {
    return { categories: await this.catalog.listCategories() };
  }

  @Get('v1/categories')
  async listV1Categories() {
    return { data: await this.catalog.listCategories(), error: null };
  }

  @Get('blogs')
  async listBlogs() {
    return { posts: await this.catalog.listBlogs() };
  }

  @Get('blogs/:slug')
  async getBlog(@Param('slug') slug: string) {
    return { post: await this.catalog.getBlogBySlug(slug) };
  }

  @Get('menu')
  async listMenu() {
    return { items: await this.catalog.listMenu() };
  }

  @Get('settings/pixel')
  async getPixel() {
    return this.catalog.getPixelSettings();
  }

  // ── Internal Endpoints (Order Service / AI BFF) ───────────────────────────

  @Post('catalog/internal/products/batch')
  async batchProducts(@Body() body: { productIds?: string[] }) {
    return this.catalog.getProductsBatch(
      Array.isArray(body?.productIds) ? body.productIds : []
    );
  }

  @Post('catalog/internal/stock-projection')
  async updateStockProjection(
    @Body() body: { productId: string; variantId?: string; availableQty: number }
  ) {
    return this.catalog.updateStockProjection(body);
  }

  // ── Admin Endpoints ───────────────────────────────────────────────────────

  @Get('admin/products')
  @UseGuards(AdminRoleGuard)
  async adminListProducts(
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    return this.catalog.adminListProducts(page, limit);
  }

  @Post('admin/products')
  @UseGuards(AdminRoleGuard)
  async adminCreateProduct(@Body() body: Record<string, unknown>) {
    return this.catalog.adminCreateProduct(body);
  }

  @Put('admin/products/:id')
  @UseGuards(AdminRoleGuard)
  async adminUpdateProduct(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    return this.catalog.adminUpdateProduct(id, body);
  }

  @Delete('admin/products/:id')
  @UseGuards(AdminRoleGuard)
  async adminDeleteProduct(@Param('id') id: string) {
    return this.catalog.adminDeleteProduct(id);
  }

  @Get('admin/categories')
  @UseGuards(AdminRoleGuard)
  async adminListCategories() {
    return { categories: await this.catalog.listCategories() };
  }

  @Post('admin/categories')
  @UseGuards(AdminRoleGuard)
  async adminCreateCategory(@Body() body: Record<string, unknown>) {
    return this.catalog.adminCreateCategory(body);
  }

  @Put('admin/categories/:id')
  @UseGuards(AdminRoleGuard)
  async adminUpdateCategory(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>
  ) {
    return this.catalog.adminUpdateCategory(id, body);
  }

  @Delete('admin/categories/:id')
  @UseGuards(AdminRoleGuard)
  async adminDeleteCategory(@Param('id') id: string) {
    return this.catalog.adminDeleteCategory(id);
  }
}
