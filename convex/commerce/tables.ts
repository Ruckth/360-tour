import { purchasePack } from '../shared/commerce/stock';
import { rangedPriceValidator } from '../shared/rangedPrice';
import { recordOrigin } from '../shared/staffTasks';
import { purchasingTables } from './purchasingTables';
import { stockExpansionTables } from './stockExpansionTables';
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { stockCoreTables } from './stockCoreTables';
import { stockCountTables } from './stockCountTables';
import { stockMarginTables } from './stockMarginTables';
import { stockValuationTables } from './stockValuationTables';
import {
  adjustmentConsent, adjustmentEffect, adjustmentFields, adjustmentKind, adjustmentTargets,
  benefitBalances, benefitBucket, benefitPause, catalogueStatus, commerceSaleSource,
  commerceSettingsFields, commerceTerms, retiredPaymentSwitchFields, handoverContent, handoverCounts, handoverKind, handoverStatus,
  ledgerGuestFact, packageContent, sessionUseKind, stockMovementKind, vatProfile, voucherCodeStatus,
  voucherEntryKind, voucherSource, voucherStatus,
} from './validators';

const reasonFields = {
  reasonCode: v.optional(v.string()),
  reasonText: v.optional(v.string()),
};

/** Staff-only: what an edit changed, written by the shared adjustment helper so History reads one stream (D19). */
const editChanges = { changes: v.optional(v.object({ before: adjustmentFields, after: adjustmentFields })) };

const adjustmentLogFields = {
  kind: adjustmentKind,
  before: adjustmentFields,
  after: adjustmentFields,
  revisionBefore: v.number(),
  revisionAfter: v.number(),
  paidLiabilityDelta: v.number(),
  goodwillFaceValueDelta: v.number(),
  quantityDelta: v.number(),
  ...reasonFields,
  actor: v.string(),
  actorLabel: v.string(),
  approvalId: v.optional(v.id('staffApprovalRequests')),
  consent: v.optional(adjustmentConsent),
  effects: v.optional(v.array(adjustmentEffect)),
  requesterKey: v.string(),
  clientKey: v.string(),
  fingerprint: v.string(),
  recordedAt: v.number(),
  businessDate: v.string(),
  /** Set when the edit came through another front door, e.g. an Ask AI card ({ via: 'askAi', changeId }). */
  origin: v.optional(recordOrigin),
};

export const commerceTables = {
  ...purchasingTables,
  ...stockExpansionTables,
  ...stockCoreTables,
  ...stockCountTables,
  ...stockValuationTables,
  ...stockMarginTables,

  productCategories: defineTable({
    name: v.string(), parentId: v.optional(v.id('productCategories')), sort: v.number(),
  }).index('by_parentId_and_sort', ['parentId', 'sort']).index('by_name', ['name']),

  products: defineTable({
    categoryId: v.id('productCategories'),
    name: v.string(),
    photoId: v.optional(v.id('_storage')),
    status: catalogueStatus,
    vatProfile,
    options: v.array(v.object({ key: v.string(), name: v.string(), values: v.array(v.object({ key: v.string(), label: v.string() })) })),
    minPrice: v.number(),
    maxPrice: v.number(),
    variantCount: v.number(),
    sort: v.number(),
    revision: v.number(),
  })
    .index('by_status_and_sort', ['status', 'sort'])
    .index('by_categoryId_and_status', ['categoryId', 'status'])
    .searchIndex('search_name', { searchField: 'name', filterFields: ['status', 'categoryId'] }),

  productVariants: defineTable({
    productId: v.id('products'),
    optionValueIds: v.array(v.string()),
    label: v.string(),
    sku: v.optional(v.string()),
    barcode: v.optional(v.string()),
    stockUnit: v.optional(v.string()), purchasePack: v.optional(purchasePack),
    photoId: v.optional(v.id('_storage')),
    price: v.number(),
    rangedPrice: v.optional(rangedPriceValidator),
    status: catalogueStatus,
    revision: v.number(),
    productName: v.optional(v.string()),
    normalizedSku: v.optional(v.string()),
    searchText: v.optional(v.string()),
    productStatus: v.optional(catalogueStatus),
    lotTracked: v.optional(v.literal(true)),
  }).index('by_productId', ['productId'])
    .index('by_normalizedSku_and_sku', ['normalizedSku', 'sku'])
    .index('by_active_product', ['status', 'productStatus'])
    .index('by_barcode', ['barcode'])
    .searchIndex('search_stock', { searchField: 'searchText', filterFields: ['status', 'productStatus'] }),

  stockLevels: defineTable({
    branchId: v.id('branches'), productId: v.id('products'), variantId: v.id('productVariants'),
    onHand: v.number(), revision: v.number(), needsRecount: v.optional(v.boolean()),
    /** When something last raised Needs recount: lot counts from before it don't clear the flag. */
    recountSince: v.optional(v.number()),
  })
    .index('by_variantId_and_branchId', ['variantId', 'branchId'])
    .index('by_branchId_and_needsRecount', ['branchId', 'needsRecount']),

  stockMovements: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'),
    delta: v.number(), before: v.number(), after: v.number(), kind: stockMovementKind,
    sourceKey: v.string(), reason: v.optional(v.string()), actor: v.string(), createdAt: v.number(),
    /** Set when `createdAt` is earlier than the writing: a count dated the day it was counted. */
    postedAt: v.optional(v.number()),
    adjustmentId: v.optional(v.id('commerceAdjustments')),
    actorLabel: v.optional(v.string()), actorSearch: v.optional(v.string()), reasonCode: v.optional(v.string()),
    itemLabel: v.optional(v.string()), sku: v.optional(v.string()),
    sourceRef: v.optional(v.string()), sourceId: v.optional(v.string()),
    originalMovementId: v.optional(v.id('stockMovements')),
    fingerprint: v.string(),
  }).index('by_variantId_and_createdAt', ['variantId', 'createdAt']).index('by_sourceKey', ['sourceKey'])
    .index('by_variantId_and_branchId_and_createdAt', ['variantId', 'branchId', 'createdAt'])
    .index('by_branch_and_date', ['branchId', 'createdAt'])
    .index('by_branch_and_kind_and_date', ['branchId', 'kind', 'createdAt'])
    .index('by_branch_and_reason_and_date', ['branchId', 'reasonCode', 'createdAt'])
    .index('by_branch_and_source', ['branchId', 'sourceId'])
    .index('by_originalMovementId', ['originalMovementId']),

  handovers: defineTable({
    kind: handoverKind,
    bookingId: v.optional(v.id('bookings')),
    orderId: v.id('orders'),
    lineId: v.id('orderLines'),
    variantId: v.optional(v.id('productVariants')),
    originalMovementId: v.optional(v.id('stockMovements')),
    unitPrice: v.number(),
    ...handoverCounts,
    contents: v.optional(v.array(handoverContent)),
    status: handoverStatus,
    successorOrderId: v.optional(v.id('orders')),
    successorLineId: v.optional(v.id('orderLines')),
    pendingReturnId: v.optional(v.id('orderReturns')),
    movementIds: v.array(v.id('stockMovements')),
    clientKey: v.string(),
    revision: v.number(),
  }).index('by_orderId_and_status', ['orderId', 'status'])
    .index('by_orderId_and_lineId', ['orderId', 'lineId'])
    .index('by_successorOrderId_and_status', ['successorOrderId', 'status'])
    .index('by_successorOrderId_and_successorLineId', ['successorOrderId', 'successorLineId']),

  packages: defineTable({
    name: v.string(), currentVersionId: v.optional(v.id('packageVersions')),
    status: catalogueStatus, sort: v.number(), revision: v.number(),
  }).index('by_status_and_sort', ['status', 'sort']),

  packageVersions: defineTable({
    packageId: v.id('packages'),
    version: v.number(),
    name: v.string(),
    price: v.number(),
    validityDays: v.number(),
    allowTransfer: v.boolean(),
    contents: v.array(packageContent),
    estimatedSplit: v.array(v.object({ contentKey: v.string(), amount: v.number() })),
  }),

  sessionGrants: defineTable({
    ownerId: v.id('customers'),
    ...commerceSaleSource,
    packageVersionId: v.id('packageVersions'),
    branchId: v.id('branches'),
    total: v.number(),
    used: v.number(),
    paidUnits: v.number(),
    goodwillUnits: v.number(),
    returnedUnits: v.number(),
    /** The sessions used now, by their number in the package (1 to `total`). Goodwill has none. */
    usedUnits: v.optional(v.array(v.number())),
    paidShare: v.number(),
    expiresAt: v.number(),
    pause: v.optional(benefitPause),
    issuedTerms: v.object({ expiresAt: v.number(), serviceIds: v.array(v.id('services')), durationMins: v.optional(v.array(v.number())), allowTransfer: v.boolean() }),
    settingsRevision: v.number(),
    terms: commerceTerms,
    grantServiceIds: v.array(v.id('grantServices')),
    pendingReturnId: v.optional(v.id('orderReturns')),
    /** When its sessions last went to another guest. From then on the sale can't be voided, and a refund needs the holder's yes. */
    passedOnAt: v.optional(v.number()),
    revision: v.number(),
  })
    // A customer's packages, latest expiry first (the profile's Packages & vouchers and timeline).
    .index('by_ownerId_and_expiresAt', ['ownerId', 'expiresAt'])
    // Everybody's packages that still run, and the ones past their last day ("Still owed").
    .index('by_expiresAt', ['expiresAt']),

  sessionUses: defineTable({
    grantId: v.id('sessionGrants'),
    kind: sessionUseKind,
    sourceKey: v.string(),
    createdAt: v.number(),
    before: benefitBalances,
    after: benefitBalances,
    guestFact: ledgerGuestFact,
    ...reasonFields,
    actor: v.string(),
    lineId: v.optional(v.id('orderLines')),
    serviceId: v.optional(v.id('services')),
    bucket: v.optional(benefitBucket),
    /** A paid use: which session of the package it was, for what it is worth (shared/commerce/returns nextSessionUnit). */
    unit: v.optional(v.number()),
    beneficiaryId: v.optional(v.id('customers')),
    activeAppointmentId: v.optional(v.id('appointments')),
    restoresUseId: v.optional(v.id('sessionUses')),
    adjustmentId: v.optional(v.id('commerceAdjustments')),
    ...editChanges,
  }).index('by_grantId_and_createdAt', ['grantId', 'createdAt']).index('by_sourceKey', ['sourceKey'])
    .index('by_grantId_and_kind_and_createdAt', ['grantId', 'kind', 'createdAt'])
    .index('by_kind_and_createdAt', ['kind','createdAt'])
    .index('by_activeAppointmentId', ['activeAppointmentId']),

  grantServices: defineTable({
    grantId: v.id('sessionGrants'), ownerId: v.id('customers'), serviceId: v.id('services'),
    branchId: v.id('branches'), usable: v.boolean(), expiresAt: v.number(),
  }),

  // Presets for future sales. Custom amounts skip the template and issued vouchers keep their terms.
  voucherTemplates: defineTable({
    name: v.string(), faceValue: v.number(), validityDays: v.number(),
    status: catalogueStatus, sort: v.number(), revision: v.number(),
  }).index('by_status_and_sort', ['status', 'sort']),

  vouchers: defineTable({
    faceValue: v.number(), paidBalance: v.number(), goodwillBalance: v.number(),
    issuedExpiresAt: v.union(v.number(), v.null()), effectiveExpiresAt: v.union(v.number(), v.null()), pause: v.optional(benefitPause),
    status: voucherStatus, branchId: v.id('branches'), source: voucherSource,
    name: v.optional(v.string()), customerId: v.optional(v.id('customers')),
    activeCodeId: v.optional(v.id('voucherCodes')), revision: v.number(),
    packageUnusedPaid: v.optional(v.number()), pendingReturnId: v.optional(v.id('orderReturns')),
    settingsRevision: v.number(), terms: commerceTerms,
  // A customer's vouchers by status and end (the profile's Packages & vouchers reads usable ones first).
  }).index('by_customerId_and_status_and_effectiveExpiresAt', ['customerId', 'status', 'effectiveExpiresAt'])
    // A customer's prepaid credit account at a branch (one per customer and branch; a merge can leave two).
    .index('by_customerId_and_sourceKind_and_branchId', ['customerId', 'source.kind', 'branchId'])
    // The nightly expiry reads the active ones whose last day has passed.
    .index('by_status_and_effectiveExpiresAt', ['status', 'effectiveExpiresAt']),

  voucherCodes: defineTable({
    voucherId: v.id('vouchers'), code: v.string(), mask: v.string(), status: voucherCodeStatus,
  }).index('by_code', ['code']),

  voucherEntries: defineTable({
    voucherId: v.id('vouchers'), kind: voucherEntryKind, sourceKey: v.string(),
    before: benefitBalances, after: benefitBalances, guestFact: ledgerGuestFact, actor: v.string(),
    ...reasonFields,
    // An end that took paid value: the last day's end it belongs to, however late it was written, and the branch.
    lostPaid: v.optional(v.object({ branchId: v.id('branches'), endedAt: v.number() })),
    adjustmentId: v.optional(v.id('commerceAdjustments')), ...editChanges, createdAt: v.number(),
  }).index('by_voucherId_and_createdAt', ['voucherId', 'createdAt']).index('by_sourceKey', ['sourceKey'])
    .index('by_voucherId_and_kind', ['voucherId', 'kind'])
    // "Expired, unused" for a branch's month.
    .index('by_lostPaid', ['lostPaid.branchId', 'lostPaid.endedAt'])
    .index('by_createdAt', ['createdAt']),

  commerceAdjustments: defineTable(v.union(
    ...adjustmentTargets.map(target => v.object({ ...target.fields, ...adjustmentLogFields })),
  )).index('by_targetType_and_targetId_and_recordedAt', ['targetType', 'targetId', 'recordedAt'])
    .index('by_requesterKey_and_clientKey', ['requesterKey', 'clientKey'])
    .index('by_businessDate_and_kind', ['businessDate', 'kind']),

  commerceSettings: defineTable({
    key: v.literal('default'), ...commerceSettingsFields, ...retiredPaymentSwitchFields,
  }).index('by_key', ['key']),
};
