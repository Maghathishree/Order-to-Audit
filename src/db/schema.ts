import {
  pgTable,
  serial,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
} from 'drizzle-orm/pg-core';

export const companySettings = pgTable('company_settings', {
  id: serial('id').primaryKey(),
  companyName: text('company_name').notNull(),
  gstin: text('gstin').notNull(),
  stateName: text('state_name').notNull(),
  stateCode: text('state_code').notNull(),
  address: text('address').notNull(),
  phone: text('phone').notNull(),
  email: text('email').notNull(),
  varianceToleranceBps: integer('variance_tolerance_bps').notNull().default(300), // 300 = 3.00%
  currentFinancialYear: text('current_financial_year').notNull().default('2026-27'),
  nextInvoiceSeq: integer('next_invoice_seq').notNull().default(1),
  nextCreditNoteSeq: integer('next_credit_note_seq').notNull().default(1),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  username: text('username').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull(),
  role: text('role').notNull(), // salesman | admin | production | accountant | owner
  passwordHash: text('password_hash').notNull(),
  phone: text('phone').default(''),
  assignedRegion: text('assigned_region').default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const customers = pgTable('customers', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  customerType: text('customer_type').notNull(), // retailer | distributor
  gstin: text('gstin').notNull().default(''),
  stateName: text('state_name').notNull(),
  stateCode: text('state_code').notNull(),
  address: text('address').notNull().default(''),
  phone: text('phone').notNull().default(''),
  assignedSalesmanId: integer('assigned_salesman_id').references(() => users.id),
  creditLimitPaisa: bigint('credit_limit_paisa', { mode: 'number' }).notNull().default(5000000),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const suppliers = pgTable('suppliers', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  gstin: text('gstin').notNull().default(''),
  stateName: text('state_name').notNull(),
  stateCode: text('state_code').notNull(),
  address: text('address').notNull().default(''),
  phone: text('phone').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const recipes = pgTable('recipes', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  productFamily: text('product_family').notNull(),
  expectedBatchWeightGrams: integer('expected_batch_weight_grams').notNull(), // e.g. 40000g for 200x200g or 80x500g
  notes: text('notes').notNull().default(''),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const items = pgTable('items', {
  id: serial('id').primaryKey(),
  sku: text('sku').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').notNull(), // raw_material | packaging | finished_good
  baseUnit: text('base_unit').notNull(), // g | ml | piece
  displayUnit: text('display_unit').notNull(), // kg | g | litre | piece | packet
  unitScaleToBase: integer('unit_scale_to_base').notNull().default(1), // 1000 for kg/litre, 1 for g/piece/packet
  hsnCode: text('hsn_code').notNull().default('21069099'),
  gstRateBps: integer('gst_rate_bps').notNull().default(500), // 500 = 5.00%
  reorderLevelMilli: bigint('reorder_level_milli', { mode: 'number' }).notNull().default(0),
  standardRatePaisa: bigint('standard_rate_paisa', { mode: 'number' }).notNull().default(0), // per displayUnit
  packWeightGrams: integer('pack_weight_grams'), // for finished_good (e.g. 200 or 500)
  packetsPerCarton: integer('packets_per_carton'), // for finished_good (e.g. 20)
  productCategory: text('product_category').notNull().default('Snacks'),
  recipeId: integer('recipe_id').references(() => recipes.id),
  pouchItemId: integer('pouch_item_id'),
  cartonItemId: integer('carton_item_id'),
  openingCostPaisa: bigint('opening_cost_paisa', { mode: 'number' }).default(0),
  isBenchmarkItem: boolean('is_benchmark_item').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const recipeIngredients = pgTable('recipe_ingredients', {
  id: serial('id').primaryKey(),
  recipeId: integer('recipe_id').references(() => recipes.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  qtyMilliPerBatch: bigint('qty_milli_per_batch', { mode: 'number' }).notNull(),
  unitLabel: text('unit_label').notNull(),
  notes: text('notes').notNull().default(''),
});

export const priceLists = pgTable('price_lists', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  customerType: text('customer_type').notNull().default('all'),
  isDefault: boolean('is_default').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const priceListItems = pgTable('price_list_items', {
  id: serial('id').primaryKey(),
  priceListId: integer('price_list_id').references(() => priceLists.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  customerId: integer('customer_id').references(() => customers.id),
  pricePaisaPerPacket: bigint('price_paisa_per_packet', { mode: 'number' }).notNull(),
  minQtyPackets: integer('min_qty_packets').notNull().default(1),
});

export const purchases = pgTable('purchases', {
  id: serial('id').primaryKey(),
  purchaseNo: text('purchase_no').notNull().unique(),
  supplierId: integer('supplier_id').references(() => suppliers.id).notNull(),
  billNo: text('bill_no').notNull(),
  billDate: text('bill_date').notNull(),
  receivedById: integer('received_by_id').references(() => users.id).notNull(),
  totalTaxablePaisa: bigint('total_taxable_paisa', { mode: 'number' }).notNull(),
  totalGstPaisa: bigint('total_gst_paisa', { mode: 'number' }).notNull(),
  totalAmountPaisa: bigint('total_amount_paisa', { mode: 'number' }).notNull(),
  notes: text('notes').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const purchaseItems = pgTable('purchase_items', {
  id: serial('id').primaryKey(),
  purchaseId: integer('purchase_id').references(() => purchases.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  qtyMilli: bigint('qty_milli', { mode: 'number' }).notNull(),
  inputQty: text('input_qty').notNull(),
  ratePaisaPerDisplayUnit: bigint('rate_paisa_per_display_unit', { mode: 'number' }).notNull(),
  gstRateBps: integer('gst_rate_bps').notNull().default(0),
  lineTaxablePaisa: bigint('line_taxable_paisa', { mode: 'number' }).notNull(),
  lineGstPaisa: bigint('line_gst_paisa', { mode: 'number' }).notNull(),
  lineTotalPaisa: bigint('line_total_paisa', { mode: 'number' }).notNull(),
  batchNo: text('batch_no').notNull().default(''),
  expiryDate: text('expiry_date').notNull().default(''),
});

export const productionRuns = pgTable('production_runs', {
  id: serial('id').primaryKey(),
  runNo: text('run_no').notNull().unique(),
  recipeId: integer('recipe_id').references(() => recipes.id).notNull(),
  finishedItemId: integer('finished_item_id').references(() => items.id).notNull(),
  batchCountMilli: integer('batch_count_milli').notNull().default(1000), // 1000 = 1.000 batch
  expectedPackets: integer('expected_packets').notNull(),
  actualGoodPackets: integer('actual_good_packets').notNull().default(0),
  damagedPouches: integer('damaged_pouches').notNull().default(0),
  cartonsUsed: integer('cartons_used').notNull().default(0),
  loosePackets: integer('loose_packets').notNull().default(0),
  labourCostPaisa: bigint('labour_cost_paisa', { mode: 'number' }).notNull().default(0),
  gasPowerCostPaisa: bigint('gas_power_cost_paisa', { mode: 'number' }).notNull().default(0),
  otherOverheadPaisa: bigint('other_overhead_paisa', { mode: 'number' }).notNull().default(0),
  rawMaterialCostPaisa: bigint('raw_material_cost_paisa', { mode: 'number' }).notNull().default(0),
  packagingCostPaisa: bigint('packaging_cost_paisa', { mode: 'number' }).notNull().default(0),
  totalCostPaisa: bigint('total_cost_paisa', { mode: 'number' }).notNull().default(0),
  costPerPacketPaisa: bigint('cost_per_packet_paisa', { mode: 'number' }).notNull().default(0),
  status: text('status').notNull().default('in_progress'), // in_progress | completed_pending_review | closed
  yieldVarianceBps: integer('yield_variance_bps').notNull().default(0),
  varianceFlagged: boolean('variance_flagged').notNull().default(false),
  varianceSummary: text('variance_summary').notNull().default(''),
  varianceReason: text('variance_reason').notNull().default(''),
  overheadsAfterDispatch: boolean('overheads_after_dispatch').notNull().default(false),
  batchCode: text('batch_code').notNull().default(''),
  expiryDate: text('expiry_date').notNull().default(''),
  startedById: integer('started_by_id').references(() => users.id).notNull(),
  closedById: integer('closed_by_id').references(() => users.id),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
  closedAt: timestamp('closed_at'),
  version: integer('version').notNull().default(1),
});

export const productionMaterials = pgTable('production_materials', {
  id: serial('id').primaryKey(),
  runId: integer('run_id').references(() => productionRuns.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  plannedQtyMilli: bigint('planned_qty_milli', { mode: 'number' }).notNull(),
  issuedQtyMilli: bigint('issued_qty_milli', { mode: 'number' }).notNull(),
  extraIssuedQtyMilli: bigint('extra_issued_qty_milli', { mode: 'number' }).notNull().default(0),
  returnedQtyMilli: bigint('returned_qty_milli', { mode: 'number' }).notNull().default(0),
  netConsumedQtyMilli: bigint('net_consumed_qty_milli', { mode: 'number' }).notNull(),
  ratePaisaAtIssue: bigint('rate_paisa_at_issue', { mode: 'number' }).notNull().default(0), // per displayUnit
  costPaisa: bigint('cost_paisa', { mode: 'number' }).notNull().default(0),
  varianceBps: integer('variance_bps').notNull().default(0),
  varianceFlagged: boolean('variance_flagged').notNull().default(false),
  varianceReason: text('variance_reason').notNull().default(''),
});

export const orders = pgTable('orders', {
  id: serial('id').primaryKey(),
  orderNo: text('order_no').notNull().unique(),
  clientOrderId: text('client_order_id').unique(),
  customerId: integer('customer_id').references(() => customers.id).notNull(),
  salesmanId: integer('salesman_id').references(() => users.id).notNull(),
  status: text('status').notNull().default('submitted'), // submitted | approved | invoiced | dispatched | rejected | on_hold | cancelled
  parentOrderId: integer('parent_order_id'),
  totalTaxablePaisa: bigint('total_taxable_paisa', { mode: 'number' }).notNull().default(0),
  totalGstPaisa: bigint('total_gst_paisa', { mode: 'number' }).notNull().default(0),
  totalAmountPaisa: bigint('total_amount_paisa', { mode: 'number' }).notNull().default(0),
  rejectionReason: text('rejection_reason').notNull().default(''),
  holdReason: text('hold_reason').notNull().default(''),
  adminNotes: text('admin_notes').notNull().default(''),
  createdOffline: boolean('created_offline').notNull().default(false),
  syncedAt: timestamp('synced_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  approvedAt: timestamp('approved_at'),
  approvedById: integer('approved_by_id').references(() => users.id),
  invoicedAt: timestamp('invoiced_at'),
  dispatchedAt: timestamp('dispatched_at'),
  version: integer('version').notNull().default(1),
});

export const orderItems = pgTable('order_items', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id').references(() => orders.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  orderedPackets: integer('ordered_packets').notNull(),
  approvedPackets: integer('approved_packets').notNull(),
  orderUnit: text('order_unit').notNull().default('packet'), // packet | carton
  inputQty: integer('input_qty').notNull(),
  unitPricePaisa: bigint('unit_price_paisa', { mode: 'number' }).notNull(),
  originalPackets: integer('original_packets').notNull(),
  originalUnitPricePaisa: bigint('original_unit_price_paisa', { mode: 'number' }).notNull(),
  lineTaxablePaisa: bigint('line_taxable_paisa', { mode: 'number' }).notNull(),
  gstRateBps: integer('gst_rate_bps').notNull().default(500),
});

export const invoices = pgTable('invoices', {
  id: serial('id').primaryKey(),
  invoiceNo: text('invoice_no').notNull().unique(),
  financialYear: text('financial_year').notNull(),
  sequenceNo: integer('sequence_no').notNull(),
  orderId: integer('order_id').references(() => orders.id).notNull(),
  customerId: integer('customer_id').references(() => customers.id).notNull(),
  placeOfSupplyState: text('place_of_supply_state').notNull(),
  placeOfSupplyCode: text('place_of_supply_code').notNull(),
  isInterState: boolean('is_inter_state').notNull().default(false),
  taxableValuePaisa: bigint('taxable_value_paisa', { mode: 'number' }).notNull(),
  cgstPaisa: bigint('cgst_paisa', { mode: 'number' }).notNull().default(0),
  sgstPaisa: bigint('sgst_paisa', { mode: 'number' }).notNull().default(0),
  igstPaisa: bigint('igst_paisa', { mode: 'number' }).notNull().default(0),
  totalAmountPaisa: bigint('total_amount_paisa', { mode: 'number' }).notNull(),
  paidAmountPaisa: bigint('paid_amount_paisa', { mode: 'number' }).notNull().default(0),
  status: text('status').notNull().default('posted'), // posted | cancelled
  issuedById: integer('issued_by_id').references(() => users.id).notNull(),
  issuedAt: timestamp('issued_at').defaultNow().notNull(),
  dueDate: text('due_date').notNull(),
  cancelledAt: timestamp('cancelled_at'),
  cancelReason: text('cancel_reason').notNull().default(''),
  version: integer('version').notNull().default(1),
});

export const invoiceItems = pgTable('invoice_items', {
  id: serial('id').primaryKey(),
  invoiceId: integer('invoice_id').references(() => invoices.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  hsnCode: text('hsn_code').notNull(),
  qtyPackets: integer('qty_packets').notNull(),
  unitPricePaisa: bigint('unit_price_paisa', { mode: 'number' }).notNull(),
  taxableValuePaisa: bigint('taxable_value_paisa', { mode: 'number' }).notNull(),
  gstRateBps: integer('gst_rate_bps').notNull(),
  cgstPaisa: bigint('cgst_paisa', { mode: 'number' }).notNull(),
  sgstPaisa: bigint('sgst_paisa', { mode: 'number' }).notNull(),
  igstPaisa: bigint('igst_paisa', { mode: 'number' }).notNull(),
  totalPaisa: bigint('total_paisa', { mode: 'number' }).notNull(),
});

export const creditNotes = pgTable('credit_notes', {
  id: serial('id').primaryKey(),
  creditNoteNo: text('credit_note_no').notNull().unique(),
  financialYear: text('financial_year').notNull(),
  sequenceNo: integer('sequence_no').notNull(),
  invoiceId: integer('invoice_id').references(() => invoices.id).notNull(),
  customerId: integer('customer_id').references(() => customers.id).notNull(),
  reason: text('reason').notNull(),
  taxableValuePaisa: bigint('taxable_value_paisa', { mode: 'number' }).notNull(),
  cgstPaisa: bigint('cgst_paisa', { mode: 'number' }).notNull(),
  sgstPaisa: bigint('sgst_paisa', { mode: 'number' }).notNull(),
  igstPaisa: bigint('igst_paisa', { mode: 'number' }).notNull(),
  totalAmountPaisa: bigint('total_amount_paisa', { mode: 'number' }).notNull(),
  goodsReturnedToStock: boolean('goods_returned_to_stock').notNull().default(false),
  issuedById: integer('issued_by_id').references(() => users.id).notNull(),
  issuedAt: timestamp('issued_at').defaultNow().notNull(),
});

export const dispatches = pgTable('dispatches', {
  id: serial('id').primaryKey(),
  dispatchNo: text('dispatch_no').notNull().unique(),
  invoiceId: integer('invoice_id').references(() => invoices.id).notNull(),
  orderId: integer('order_id').references(() => orders.id).notNull(),
  vehicleNo: text('vehicle_no').notNull(),
  driverName: text('driver_name').notNull().default(''),
  notes: text('notes').notNull().default(''),
  dispatchedById: integer('dispatched_by_id').references(() => users.id).notNull(),
  dispatchedAt: timestamp('dispatched_at').defaultNow().notNull(),
});

export const payments = pgTable('payments', {
  id: serial('id').primaryKey(),
  receiptNo: text('receipt_no').notNull().unique(),
  customerId: integer('customer_id').references(() => customers.id).notNull(),
  invoiceId: integer('invoice_id').references(() => invoices.id).notNull(),
  amountPaisa: bigint('amount_paisa', { mode: 'number' }).notNull(),
  paymentMode: text('payment_mode').notNull().default('upi'), // cash | upi | neft | cheque
  referenceNo: text('reference_no').notNull().default(''),
  status: text('status').notNull().default('posted'), // posted | reversed
  reversalReason: text('reversal_reason').notNull().default(''),
  reversedById: integer('reversed_by_id').references(() => users.id),
  reversedAt: timestamp('reversed_at'),
  recordedById: integer('recorded_by_id').references(() => users.id).notNull(),
  paymentDate: text('payment_date').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const stockLedger = pgTable('stock_ledger', {
  id: serial('id').primaryKey(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  movementType: text('movement_type').notNull(),
  qtyDeltaMilli: bigint('qty_delta_milli', { mode: 'number' }).notNull(),
  unitCostPaisaPerDisplay: bigint('unit_cost_paisa_per_display', { mode: 'number' }).notNull().default(0),
  valueDeltaPaisa: bigint('value_delta_paisa', { mode: 'number' }).notNull().default(0),
  sourceType: text('source_type').notNull(),
  sourceId: integer('source_id').notNull().default(0),
  sourceRef: text('source_ref').notNull(),
  batchNo: text('batch_no').notNull().default(''),
  expiryDate: text('expiry_date').notNull().default(''),
  notes: text('notes').notNull().default(''),
  createdById: integer('created_by_id').references(() => users.id),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const stockReservations = pgTable('stock_reservations', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id').references(() => orders.id).notNull(),
  itemId: integer('item_id').references(() => items.id).notNull(),
  reservedQtyMilli: bigint('reserved_qty_milli', { mode: 'number' }).notNull(),
  status: text('status').notNull().default('active'), // active | released | fulfilled
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  entityType: text('entity_type').notNull(),
  entityId: integer('entity_id').notNull(),
  entityRef: text('entity_ref').notNull(),
  action: text('action').notNull(),
  actorId: integer('actor_id').references(() => users.id),
  actorName: text('actor_name').notNull(),
  actorRole: text('actor_role').notNull(),
  beforeJson: jsonb('before_json'),
  afterJson: jsonb('after_json'),
  note: text('note').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
