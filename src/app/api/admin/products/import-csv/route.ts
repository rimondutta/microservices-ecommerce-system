import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { z } from 'zod'
import { authOptions } from '@/lib/auth'
import connectToDatabase from '@/lib/db'
import Product from '@/models/Product'
import Category from '@/models/Category'
import { touchProductsTimestamp } from '@/lib/lastUpdated'
import {
  generateSampleCsv,
  parseCsvText,
  convertCsvToProducts,
  ParsedCsvProduct,
} from '@/lib/csvHelper'

const MAX_CSV_UPLOAD_BYTES = 2 * 1024 * 1024 // 2 MB cap
const MAX_CSV_ROWS = 500
const IMPORT_CHUNK_SIZE = 50
const IMPORT_TIMEOUT_MS = 45_000

const ALLOWED_CSV_MIME_TYPES = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'text/plain',
])

const CsvProductRowSchema = z.object({
  title: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(220).optional(),
  price: z.number().finite().nonnegative().max(10_000_000),
  compareAtPrice: z.number().finite().nonnegative().max(10_000_000).nullable().optional(),
  category: z.string().trim().max(100).optional(),
  inventory: z.number().int().min(0).max(1_000_000),
  description: z.string().max(5000).optional(),
  longDescription: z.string().max(20000).optional(),
  ageRange: z.string().max(50).optional(),
  badge: z.string().max(50).optional(),
  images: z
    .array(
      z.object({
        url: z
          .string()
          .refine((u) => u.startsWith('https://') || u.startsWith('/'), 'Image URL must use HTTPS or relative path'),
        alt: z.string().max(200).optional(),
      })
    )
    .max(20)
    .default([]),
  tags: z.array(z.string().max(60)).max(30).default([]),
  isPublished: z.boolean(),
})

function generateUniqueSlug(base: string, index: number): string {
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120)
  if (!clean) return `product-${Date.now()}-${index}`
  return clean
}

// GET: Download sample CSV template (admin/manager only)
export async function GET() {
  try {
    const session = await getServerSession(authOptions)
    if (!session || !['admin', 'manager'].includes((session.user as { role?: string })?.role || '')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const csv = generateSampleCsv()
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="products_sample_template.csv"',
      },
    })
  } catch (error: unknown) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to generate template' },
      { status: 500 }
    )
  }
}

// POST: Import products from CSV cleanly in bounded chunks
export async function POST(req: Request) {
  const startedAt = Date.now()

  try {
    const session = await getServerSession(authOptions)
    if (!session || !['admin', 'manager'].includes((session.user as { role?: string })?.role || '')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const declaredLength = Number(req.headers.get('content-length') || 0)
    if (declaredLength > MAX_CSV_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: `CSV upload exceeds ${MAX_CSV_UPLOAD_BYTES / (1024 * 1024)}MB size limit.` },
        { status: 413 }
      )
    }

    let rawCandidates: ParsedCsvProduct[] = []
    let updateExisting = false
    const contentType = (req.headers.get('content-type') || '').toLowerCase()

    if (contentType.includes('application/json')) {
      const body = await req.json()
      rawCandidates = Array.isArray(body.products) ? body.products : []
      updateExisting = Boolean(body.updateExisting)
    } else if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData()
      const file = formData.get('file') as File | null
      updateExisting = formData.get('updateExisting') === 'true'

      if (!file) {
        return NextResponse.json({ error: 'No CSV file uploaded' }, { status: 400 })
      }
      if (file.size > MAX_CSV_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: `CSV file exceeds ${MAX_CSV_UPLOAD_BYTES / (1024 * 1024)}MB size limit.` },
          { status: 413 }
        )
      }
      const lowerName = (file.name || '').toLowerCase()
      if (!lowerName.endsWith('.csv') || (file.type && !ALLOWED_CSV_MIME_TYPES.has(file.type))) {
        return NextResponse.json(
          { error: 'Invalid file format. Only .csv files are permitted.' },
          { status: 400 }
        )
      }

      const text = await file.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_CSV_UPLOAD_BYTES) {
        return NextResponse.json({ error: 'CSV payload too large' }, { status: 413 })
      }
      const rows = parseCsvText(text)
      if (rows.length - 1 > MAX_CSV_ROWS) {
        return NextResponse.json(
          { error: `CSV exceeds maximum row limit of ${MAX_CSV_ROWS} products per import.` },
          { status: 400 }
        )
      }
      const parseResult = convertCsvToProducts(rows)
      if (parseResult.errors.length > 0 && parseResult.valid.length === 0) {
        return NextResponse.json(
          {
            error: 'CSV contains errors and no valid products could be found',
            errors: parseResult.errors,
          },
          { status: 400 }
        )
      }
      rawCandidates = parseResult.valid
    } else {
      const text = await req.text()
      if (Buffer.byteLength(text, 'utf8') > MAX_CSV_UPLOAD_BYTES) {
        return NextResponse.json({ error: 'CSV payload too large' }, { status: 413 })
      }
      const rows = parseCsvText(text)
      if (rows.length - 1 > MAX_CSV_ROWS) {
        return NextResponse.json(
          { error: `CSV exceeds maximum row limit of ${MAX_CSV_ROWS} products per import.` },
          { status: 400 }
        )
      }
      const parseResult = convertCsvToProducts(rows)
      rawCandidates = parseResult.valid
    }

    if (!rawCandidates.length) {
      return NextResponse.json({ error: 'No valid products to import' }, { status: 400 })
    }
    if (rawCandidates.length > MAX_CSV_ROWS) {
      return NextResponse.json(
        { error: `Maximum ${MAX_CSV_ROWS} products allowed per import batch.` },
        { status: 400 }
      )
    }

    // Validate every product row strictly with Zod allowlist
    const productsToImport: ParsedCsvProduct[] = []
    const validationErrors: { row: number; title: string; error: string }[] = []

    rawCandidates.forEach((candidate, idx) => {
      const parsed = CsvProductRowSchema.safeParse(candidate)
      if (!parsed.success) {
        validationErrors.push({
          row: idx + 1,
          title: String(candidate?.title || 'Unknown'),
          error: parsed.error.issues[0]?.message || 'Validation failed',
        })
      } else {
        productsToImport.push(parsed.data)
      }
    })

    if (!productsToImport.length) {
      return NextResponse.json(
        {
          error: 'No rows passed product schema validation',
          errors: validationErrors,
        },
        { status: 400 }
      )
    }

    await connectToDatabase()

    // 1. Pre-load categories cleanly
    const allCategories = await Category.find({}).select('_id name slug').lean()
    const categoryMap = new Map<string, string>()
    for (const cat of allCategories as Array<{ _id: { toString(): string }; name: string; slug: string }>) {
      categoryMap.set(cat.name.toLowerCase().trim(), cat._id.toString())
      if (cat.slug) categoryMap.set(cat.slug.toLowerCase().trim(), cat._id.toString())
    }

    // 2. Create missing categories if specified
    const missingCategoryNames = new Set<string>()
    for (const p of productsToImport) {
      if (p.category) {
        const lower = p.category.toLowerCase().trim()
        if (!categoryMap.has(lower)) {
          missingCategoryNames.add(p.category.trim())
        }
      }
    }

    for (const catName of missingCategoryNames) {
      const catSlug = generateUniqueSlug(catName, 0)
      try {
        const newCat = await Category.create({
          name: catName,
          slug: catSlug,
          isActive: true,
        })
        categoryMap.set(catName.toLowerCase().trim(), newCat._id.toString())
      } catch {
        const existing = await Category.findOne({ name: catName }).select('_id').lean()
        if (existing) {
          categoryMap.set(
            catName.toLowerCase().trim(),
            (existing as { _id: { toString(): string } })._id.toString()
          )
        }
      }
    }

    // 3. Batch-lookup existing slugs & execute chunked bulkWrite operations
    let createdCount = 0
    let updatedCount = 0
    const errors = [...validationErrors]
    let skippedCount = validationErrors.length

    for (let offset = 0; offset < productsToImport.length; offset += IMPORT_CHUNK_SIZE) {
      if (Date.now() - startedAt > IMPORT_TIMEOUT_MS) {
        return NextResponse.json(
          { error: 'CSV import exceeded execution timeout budget', createdCount, updatedCount, errors },
          { status: 408 }
        )
      }

      const chunk = productsToImport.slice(offset, offset + IMPORT_CHUNK_SIZE)
      const chunkSlugs = chunk.map((p, idx) =>
        p.slug ? generateUniqueSlug(p.slug, offset + idx) : generateUniqueSlug(p.title, offset + idx)
      )

      const existingDocs = await Product.find({ slug: { $in: chunkSlugs } })
        .select('slug')
        .lean()
      const existingSlugSet = new Set(
        (existingDocs as Array<{ slug: string }>).map((d) => d.slug)
      )

      const bulkOps: import('mongoose').AnyBulkWriteOperation[] = []

      for (let i = 0; i < chunk.length; i++) {
        const p = chunk[i]
        const baseSlug = chunkSlugs[i]
        const categoryId = p.category ? categoryMap.get(p.category.toLowerCase().trim()) : undefined

        const allowlistedFields = {
          title: p.title,
          price: p.price,
          ...(p.compareAtPrice !== undefined ? { compareAtPrice: p.compareAtPrice } : {}),
          ...(categoryId ? { category: categoryId } : {}),
          inventory: p.inventory,
          ...(p.description ? { description: p.description } : {}),
          ...(p.longDescription ? { longDescription: p.longDescription } : {}),
          ...(p.ageRange ? { ageRange: p.ageRange } : {}),
          ...(p.badge ? { badge: p.badge } : {}),
          ...(p.images.length > 0 ? { images: p.images } : {}),
          ...(p.tags.length > 0 ? { tags: p.tags } : {}),
          isPublished: p.isPublished,
        }

        if (existingSlugSet.has(baseSlug)) {
          if (updateExisting) {
            bulkOps.push({
              updateOne: {
                filter: { slug: baseSlug },
                update: { $set: allowlistedFields },
              },
            })
            updatedCount++
          } else {
            const uniqueSlug = `${baseSlug}-${Date.now().toString(36)}-${offset + i}`
            bulkOps.push({
              insertOne: {
                document: { ...allowlistedFields, slug: uniqueSlug },
              },
            })
            createdCount++
          }
        } else {
          existingSlugSet.add(baseSlug)
          bulkOps.push({
            insertOne: {
              document: { ...allowlistedFields, slug: baseSlug },
            },
          })
          createdCount++
        }
      }

      if (bulkOps.length > 0) {
        try {
          await Product.bulkWrite(bulkOps, { ordered: false })
        } catch (bulkErr: unknown) {
          errors.push({
            row: offset + 1,
            title: 'Bulk chunk error',
            error: bulkErr instanceof Error ? bulkErr.message : String(bulkErr),
          })
          skippedCount += bulkOps.length
        }
      }
    }

    await touchProductsTimestamp()
    try {
      const { invalidateCache } = await import('@/lib/cache')
      await invalidateCache('products:*', 'product:*', 'home:*', 'api:products:*')
    } catch {
      // cache optional
    }

    return NextResponse.json({
      success: true,
      message: `Import completed: ${createdCount} created, ${updatedCount} updated, ${skippedCount} failed.`,
      createdCount,
      updatedCount,
      skippedCount,
      totalProcessed: rawCandidates.length,
      errors,
    })
  } catch (error: unknown) {
    console.error('[CSV Import Error]:', error instanceof Error ? error.message : String(error))
    return NextResponse.json(
      { error: 'Internal server error during import' },
      { status: 500 }
    )
  }
}
