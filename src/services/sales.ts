import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  companySettings,
  creditNotes,
  customers,
  dispatches,
  invoiceItems,
  invoices,
  items,
  orderItems,
  orders,
  payments,
  priceListItems,
  priceLists,
  stockReservations,
  users,
} from '../db/schema.ts';
import { computeBps, rupeesInputToPaisa } from '../lib/math.ts';
import type { AuthenticatedUser } from '../middleware/auth.ts';
import { recordAudit } from './audit.ts';
import { lockAndGetItemBalance, postStockInward, postStockOutward } from './inventory.ts';

export async function getPriceForCustomerItem(customerId: number, itemId: number): Promise<number> {
  // 1. Customer-specific price override
  const custSpecific = await db
    .select()
    .from(priceListItems)
    .where(and(eq(priceListItems.customerId, customerId), eq(priceListItems.itemId, itemId)))
    .limit(1);
  if (custSpecific.length > 0) return custSpecific[0].pricePaisaPerPacket;

  // 2. Default price list item
  const defaultList = await db
    .select()
    .from(priceLists)
    .where(and(eq(priceLists.isDefault, true), eq(priceLists.isActive, true)))
    .limit(1);
  if (defaultList.length > 0) {
    const pli = await db
      .select()
      .from(priceListItems)
      .where(
        and(
          eq(priceListItems.priceListId, defaultList[0].id),
          eq(priceListItems.itemId, itemId),
          sql`${priceListItems.customerId} IS NULL`
        )
      )
      .limit(1);
    if (pli.length > 0) return pli[0].pricePaisaPerPacket;
  }

  // 3. Fallback to item standard rate
  const [it] = await db.select().from(items).where(eq(items.id, itemId)).limit(1);
  return it?.standardRatePaisa ?? 0;
}

export async function createOrder(
  actor: AuthenticatedUser,
  input: {
    customerId: number;
    clientOrderId?: string;
    createdOffline?: boolean;
    lines: Array<{
      itemId: number;
      qty: number;
      unit: 'packet' | 'carton';
    }>;
  }
) {
  if (!input.lines || input.lines.length === 0) {
    throw new Error('At least one product line is required.');
  }

  return await db.transaction(async (tx) => {
    // Idempotency check for offline sync retries
    if (input.clientOrderId) {
      const existing = await tx
        .select()
        .from(orders)
        .where(eq(orders.clientOrderId, input.clientOrderId))
        .limit(1);
      if (existing.length > 0) {
        return { duplicate: true, order: existing[0] };
      }
    }

    const [customer] = await tx.select().from(customers).where(eq(customers.id, input.customerId)).limit(1);
    if (!customer) throw new Error('Customer not found.');
    if (actor.role === 'salesman' && customer.assignedSalesmanId && customer.assignedSalesmanId !== actor.id) {
      throw new Error('Access denied: This customer is not assigned to your territory.');
    }

    const maxRes = await tx.select({ maxId: sql<string>`COALESCE(MAX(${orders.id}), 0)` }).from(orders);
    const nextNum = Number(maxRes[0]?.maxId ?? 0) + 1;
    const orderNo = `ORD-${new Date().getFullYear()}-${String(nextNum).padStart(4, '0')}`;

    let totalTaxablePaisa = 0;
    let totalGstPaisa = 0;

    const preparedLines: Array<{
      itemId: number;
      orderedPackets: number;
      orderUnit: 'packet' | 'carton';
      inputQty: number;
      unitPricePaisa: number;
      lineTaxablePaisa: number;
      gstRateBps: number;
    }> = [];

    for (const l of input.lines) {
      const [item] = await tx.select().from(items).where(eq(items.id, l.itemId)).limit(1);
      if (!item || item.category !== 'finished_good') {
        throw new Error(`Invalid finished product #${l.itemId}`);
      }
      if (!item.isActive) {
        throw new Error(`Product "${item.name}" is inactive and cannot be ordered.`);
      }
      if (!Number.isInteger(l.qty) || l.qty <= 0) {
        throw new Error(`Quantity for ${item.name} must be a positive whole number.`);
      }

      const orderedPackets =
        l.unit === 'carton' ? l.qty * (item.packetsPerCarton ?? 20) : l.qty;
      const unitPricePaisa = await getPriceForCustomerItem(customer.id, item.id);
      const lineTaxablePaisa = orderedPackets * unitPricePaisa;
      const lineGstPaisa = computeBps(lineTaxablePaisa, item.gstRateBps);

      totalTaxablePaisa += lineTaxablePaisa;
      totalGstPaisa += lineGstPaisa;

      preparedLines.push({
        itemId: item.id,
        orderedPackets,
        orderUnit: l.unit,
        inputQty: l.qty,
        unitPricePaisa,
        lineTaxablePaisa,
        gstRateBps: item.gstRateBps,
      });
    }

    const [created] = await tx
      .insert(orders)
      .values({
        orderNo,
        clientOrderId: input.clientOrderId || null,
        customerId: customer.id,
        salesmanId: actor.id,
        status: 'submitted',
        totalTaxablePaisa,
        totalGstPaisa,
        totalAmountPaisa: totalTaxablePaisa + totalGstPaisa,
        createdOffline: Boolean(input.createdOffline),
        syncedAt: input.createdOffline ? new Date() : null,
      })
      .returning();

    for (const pl of preparedLines) {
      await tx.insert(orderItems).values({
        orderId: created.id,
        itemId: pl.itemId,
        orderedPackets: pl.orderedPackets,
        approvedPackets: pl.orderedPackets,
        orderUnit: pl.orderUnit,
        inputQty: pl.inputQty,
        unitPricePaisa: pl.unitPricePaisa,
        originalPackets: pl.orderedPackets,
        originalUnitPricePaisa: pl.unitPricePaisa,
        lineTaxablePaisa: pl.lineTaxablePaisa,
        gstRateBps: pl.gstRateBps,
      });
    }

    await recordAudit(tx, {
      entityType: 'order',
      entityId: created.id,
      entityRef: created.orderNo,
      action: input.createdOffline ? 'order_synced' : 'order_submitted',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: {
        orderNo: created.orderNo,
        customer: customer.name,
        totalAmountPaisa: created.totalAmountPaisa,
        lines: preparedLines,
      },
      note: `${input.createdOffline ? 'Synced offline order' : 'Submitted order'} for ${customer.name}`,
    });

    return { duplicate: false, order: created };
  });
}

export async function editOrderByAdmin(
  actor: AuthenticatedUser,
  orderId: number,
  input: {
    expectedVersion: number;
    adminNotes?: string;
    lines: Array<{ orderItemId: number; approvedPackets: number; unitPricePaisa: number }>;
  }
) {
  return await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw new Error('Order not found.');
    if (order.version !== input.expectedVersion) {
      throw new Error('CONFLICT: This order was updated by another user. Please refresh.');
    }
    if (!['submitted', 'on_hold'].includes(order.status)) {
      throw new Error('Only submitted or held orders can be edited.');
    }

    let totalTaxable = 0;
    let totalGst = 0;
    const changes: Array<Record<string, unknown>> = [];

    for (const l of input.lines) {
      if (!Number.isInteger(l.approvedPackets) || l.approvedPackets <= 0) {
        throw new Error('Approved packets must be a positive integer.');
      }
      if (!Number.isInteger(l.unitPricePaisa) || l.unitPricePaisa <= 0) {
        throw new Error('Unit price must be positive.');
      }
      const [oi] = await tx
        .select()
        .from(orderItems)
        .where(and(eq(orderItems.id, l.orderItemId), eq(orderItems.orderId, order.id)))
        .limit(1);
      if (!oi) throw new Error(`Order line #${l.orderItemId} not found.`);

      const lineTaxable = l.approvedPackets * l.unitPricePaisa;
      const lineGst = computeBps(lineTaxable, oi.gstRateBps);
      totalTaxable += lineTaxable;
      totalGst += lineGst;

      if (oi.approvedPackets !== l.approvedPackets || oi.unitPricePaisa !== l.unitPricePaisa) {
        changes.push({
          itemId: oi.itemId,
          oldPackets: oi.approvedPackets,
          newPackets: l.approvedPackets,
          oldPricePaisa: oi.unitPricePaisa,
          newPricePaisa: l.unitPricePaisa,
        });
      }

      await tx
        .update(orderItems)
        .set({
          approvedPackets: l.approvedPackets,
          unitPricePaisa: l.unitPricePaisa,
          lineTaxablePaisa: lineTaxable,
        })
        .where(eq(orderItems.id, oi.id));
    }

    const [updated] = await tx
      .update(orders)
      .set({
        totalTaxablePaisa: totalTaxable,
        totalGstPaisa: totalGst,
        totalAmountPaisa: totalTaxable + totalGst,
        adminNotes: input.adminNotes !== undefined ? input.adminNotes : order.adminNotes,
        version: order.version + 1,
      })
      .where(and(eq(orders.id, order.id), eq(orders.version, order.version)))
      .returning();

    if (!updated) throw new Error('CONFLICT: Order modified concurrently.');

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_edited_by_admin',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      beforeJson: { totalAmountPaisa: order.totalAmountPaisa },
      afterJson: { totalAmountPaisa: updated.totalAmountPaisa, changes },
      note: `Admin edited order ${order.orderNo} (${changes.length} line change(s))`,
    });

    return updated;
  });
}

export async function approveOrder(
  actor: AuthenticatedUser,
  orderId: number,
  input: {
    expectedVersion: number;
    mode?: 'full' | 'split_backorder' | 'awaiting_stock';
  }
) {
  return await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw new Error('Order not found.');
    if (order.version !== input.expectedVersion) {
      throw new Error('CONFLICT: Order was modified by another user. Please refresh.');
    }
    if (!['submitted', 'on_hold'].includes(order.status)) {
      throw new Error(`Order in status '${order.status}' cannot be approved.`);
    }

    const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    if (lines.length === 0) throw new Error('Order has no items.');

    const shortages: Array<{
      orderItemId: number;
      itemId: number;
      itemName: string;
      requestedPackets: number;
      availablePackets: number;
      shortagePackets: number;
    }> = [];
    const availByLine = new Map<number, number>();

    for (const l of lines) {
      const bal = await lockAndGetItemBalance(tx, l.itemId);
      const availPackets = Math.max(0, Math.floor(bal.availableMilli / (1000 * bal.unitScaleToBase)));
      availByLine.set(l.id, availPackets);
      if (availPackets < l.approvedPackets) {
        shortages.push({
          orderItemId: l.id,
          itemId: l.itemId,
          itemName: bal.name,
          requestedPackets: l.approvedPackets,
          availablePackets: availPackets,
          shortagePackets: l.approvedPackets - availPackets,
        });
      }
    }

    if (shortages.length > 0 && input.mode !== 'split_backorder' && input.mode !== 'awaiting_stock') {
      const msg = shortages
        .map((s) => `${s.itemName}: shortage of ${s.shortagePackets} packets (available ${s.availablePackets}, requested ${s.requestedPackets})`)
        .join('; ');
      throw new Error(`INSUFFICIENT_STOCK: ${msg}`);
    }

    let backorder: typeof orders.$inferSelect | null = null;

    if (shortages.length > 0 && input.mode === 'split_backorder') {
      const shortageMap = new Map(shortages.map((s) => [s.orderItemId, s]));
      const backorderLines: Array<{ itemId: number; packets: number; unitPricePaisa: number; gstRateBps: number }> = [];

      let mainTaxable = 0;
      let mainGst = 0;

      for (const l of lines) {
        const sh = shortageMap.get(l.id);
        const shipPackets = sh ? sh.availablePackets : l.approvedPackets;
        const remPackets = sh ? sh.shortagePackets : 0;

        if (shipPackets <= 0 && shortages.length === lines.length) {
          throw new Error('Zero available stock to split. Place order on Hold instead.');
        }

        const lineTax = shipPackets * l.unitPricePaisa;
        mainTaxable += lineTax;
        mainGst += computeBps(lineTax, l.gstRateBps);

        await tx
          .update(orderItems)
          .set({ approvedPackets: shipPackets, lineTaxablePaisa: lineTax })
          .where(eq(orderItems.id, l.id));

        if (shipPackets > 0) {
          await tx.insert(stockReservations).values({
            orderId: order.id,
            itemId: l.itemId,
            reservedQtyMilli: shipPackets * 1000,
            status: 'active',
          });
        }

        if (remPackets > 0) {
          backorderLines.push({
            itemId: l.itemId,
            packets: remPackets,
            unitPricePaisa: l.unitPricePaisa,
            gstRateBps: l.gstRateBps,
          });
        }
      }

      await tx
        .update(orders)
        .set({
          totalTaxablePaisa: mainTaxable,
          totalGstPaisa: mainGst,
          totalAmountPaisa: mainTaxable + mainGst,
        })
        .where(eq(orders.id, order.id));

      // Create linked backorder
      if (backorderLines.length > 0) {
        const maxRes = await tx.select({ maxId: sql<string>`COALESCE(MAX(${orders.id}), 0)` }).from(orders);
        const nextNum = Number(maxRes[0]?.maxId ?? 0) + 1;
        const boNo = `BO-${new Date().getFullYear()}-${String(nextNum).padStart(4, '0')}`;
        let boTax = 0;
        let boGst = 0;
        for (const bl of backorderLines) {
          const lt = bl.packets * bl.unitPricePaisa;
          boTax += lt;
          boGst += computeBps(lt, bl.gstRateBps);
        }
        const [bo] = await tx
          .insert(orders)
          .values({
            orderNo: boNo,
            customerId: order.customerId,
            salesmanId: order.salesmanId,
            status: 'submitted',
            parentOrderId: order.id,
            totalTaxablePaisa: boTax,
            totalGstPaisa: boGst,
            totalAmountPaisa: boTax + boGst,
            adminNotes: `Linked backorder from ${order.orderNo}`,
          })
          .returning();
        for (const bl of backorderLines) {
          await tx.insert(orderItems).values({
            orderId: bo.id,
            itemId: bl.itemId,
            orderedPackets: bl.packets,
            approvedPackets: bl.packets,
            orderUnit: 'packet',
            inputQty: bl.packets,
            unitPricePaisa: bl.unitPricePaisa,
            originalPackets: bl.packets,
            originalUnitPricePaisa: bl.unitPricePaisa,
            lineTaxablePaisa: bl.packets * bl.unitPricePaisa,
            gstRateBps: bl.gstRateBps,
          });
        }
        backorder = bo;
        await recordAudit(tx, {
          entityType: 'order',
          entityId: bo.id,
          entityRef: bo.orderNo,
          action: 'backorder_created',
          actorId: actor.id,
          actorName: actor.fullName,
          actorRole: actor.role,
          afterJson: { parentOrderNo: order.orderNo, backorderNo: bo.orderNo },
          note: `Auto-created linked backorder ${bo.orderNo} from ${order.orderNo}`,
        });
      }
    } else if (shortages.length > 0 && input.mode === 'awaiting_stock') {
      // Approve full ordered qty now; reserve only whatever unreserved stock exists today
      for (const l of lines) {
        const availPackets = availByLine.get(l.id) ?? 0;
        const reservePackets = Math.min(l.approvedPackets, Math.max(0, availPackets));
        if (reservePackets > 0) {
          await tx.insert(stockReservations).values({
            orderId: order.id,
            itemId: l.itemId,
            reservedQtyMilli: reservePackets * 1000,
            status: 'active',
          });
        }
      }
    } else {
      // Full stock available -> reserve full approved qty
      for (const l of lines) {
        await tx.insert(stockReservations).values({
          orderId: order.id,
          itemId: l.itemId,
          reservedQtyMilli: l.approvedPackets * 1000,
          status: 'active',
        });
      }
    }

    const [approvedOrder] = await tx
      .update(orders)
      .set({
        status: 'approved',
        holdReason: '',
        approvedAt: new Date(),
        approvedById: actor.id,
        version: order.version + 1,
      })
      .where(and(eq(orders.id, order.id), eq(orders.version, order.version)))
      .returning();

    if (!approvedOrder) throw new Error('CONFLICT: Order modified concurrently.');

    const awaitingNote =
      shortages.length > 0 && input.mode === 'awaiting_stock'
        ? `Approved ${order.orderNo} (awaiting stock: ${shortages.map((s) => `${s.itemName} short ${s.shortagePackets} pkts`).join(', ')})`
        : null;

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_approved',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: {
        status: 'approved',
        backorderNo: backorder?.orderNo ?? null,
        awaitingStock: Boolean(awaitingNote),
      },
      note: backorder
        ? `Approved available stock on ${order.orderNo}; created backorder ${backorder.orderNo}`
        : awaitingNote ?? `Approved ${order.orderNo} and reserved finished stock`,
    });

    return { order: approvedOrder, backorder };
  });
}

export async function holdOrder(
  actor: AuthenticatedUser,
  orderId: number,
  reason: string,
  expectedVersion: number
) {
  return await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw new Error('Order not found.');
    if (order.version !== expectedVersion) {
      throw new Error('CONFLICT: Order was modified by another user.');
    }
    if (order.status !== 'submitted') {
      throw new Error('Only submitted orders can be put on hold.');
    }
    const [updated] = await tx
      .update(orders)
      .set({
        status: 'on_hold',
        holdReason: reason.trim() || 'Held pending stock availability',
        version: order.version + 1,
      })
      .where(and(eq(orders.id, order.id), eq(orders.version, order.version)))
      .returning();
    if (!updated) throw new Error('CONFLICT: Order modified concurrently.');

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_held',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      note: updated.holdReason,
    });
    return updated;
  });
}

export async function rejectOrder(
  actor: AuthenticatedUser,
  orderId: number,
  reason: string,
  expectedVersion: number
) {
  if (!reason.trim()) throw new Error('Rejection reason is required.');

  return await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw new Error('Order not found.');
    if (order.version !== expectedVersion) {
      throw new Error('CONFLICT: Order was modified by another user.');
    }
    if (!['submitted', 'approved', 'on_hold'].includes(order.status)) {
      throw new Error('Only submitted, held, or approved orders can be rejected.');
    }

    // Release active reservations if it was approved
    if (order.status === 'approved') {
      await tx
        .update(stockReservations)
        .set({ status: 'released', updatedAt: new Date() })
        .where(and(eq(stockReservations.orderId, order.id), eq(stockReservations.status, 'active')));
    }

    const [updated] = await tx
      .update(orders)
      .set({
        status: 'rejected',
        rejectionReason: reason.trim(),
        version: order.version + 1,
      })
      .where(and(eq(orders.id, order.id), eq(orders.version, order.version)))
      .returning();

    if (!updated) throw new Error('CONFLICT: Order modified concurrently.');

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_rejected',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: { rejectionReason: reason.trim() },
      note: `Rejected ${order.orderNo}: ${reason.trim()}`,
    });

    return updated;
  });
}

export async function createGstInvoice(
  actor: AuthenticatedUser,
  orderId: number,
  expectedVersion: number
) {
  return await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw new Error('Order not found.');
    if (order.version !== expectedVersion) {
      throw new Error('CONFLICT: Order was modified by another user.');
    }
    if (order.status !== 'approved') {
      throw new Error('Only approved orders can be invoiced.');
    }

    // Lock companySettings for sequential FY GST invoice numbering
    const lockedSettings = await tx.execute(
      sql`SELECT id, state_name, state_code, current_financial_year, next_invoice_seq FROM company_settings LIMIT 1 FOR UPDATE`
    );
    if (lockedSettings.rows.length === 0) throw new Error('Company settings missing.');
    const cs = lockedSettings.rows[0] as Record<string, unknown>;
    const fy = String(cs.current_financial_year);
    const seqNo = Number(cs.next_invoice_seq);
    const companyStateCode = String(cs.state_code);
    const invoiceNo = `INV/${fy}/${String(seqNo).padStart(4, '0')}`;

    const [customer] = await tx.select().from(customers).where(eq(customers.id, order.customerId)).limit(1);
    if (!customer) throw new Error('Customer not found.');

    const isInterState = customer.stateCode !== companyStateCode;
    const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));

    let totalTaxable = 0;
    let totalCgst = 0;
    let totalSgst = 0;
    let totalIgst = 0;

    const invLinePayloads: Array<{
      itemId: number;
      hsnCode: string;
      qtyPackets: number;
      unitPricePaisa: number;
      taxableValuePaisa: number;
      gstRateBps: number;
      cgstPaisa: number;
      sgstPaisa: number;
      igstPaisa: number;
      totalPaisa: number;
    }> = [];

    for (const l of lines) {
      if (l.approvedPackets <= 0) continue;
      const [item] = await tx.select().from(items).where(eq(items.id, l.itemId)).limit(1);
      if (!item) continue;

      const taxable = l.approvedPackets * l.unitPricePaisa;
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      if (isInterState) {
        igst = computeBps(taxable, l.gstRateBps);
      } else {
        const halfBps = Math.floor(l.gstRateBps / 2);
        cgst = computeBps(taxable, halfBps);
        sgst = computeBps(taxable, l.gstRateBps - halfBps);
      }
      const lineTotal = taxable + cgst + sgst + igst;
      totalTaxable += taxable;
      totalCgst += cgst;
      totalSgst += sgst;
      totalIgst += igst;

      invLinePayloads.push({
        itemId: item.id,
        hsnCode: item.hsnCode,
        qtyPackets: l.approvedPackets,
        unitPricePaisa: l.unitPricePaisa,
        taxableValuePaisa: taxable,
        gstRateBps: l.gstRateBps,
        cgstPaisa: cgst,
        sgstPaisa: sgst,
        igstPaisa: igst,
        totalPaisa: lineTotal,
      });
    }

    const totalAmount = totalTaxable + totalCgst + totalSgst + totalIgst;
    const dueDateObj = new Date();
    dueDateObj.setDate(dueDateObj.getDate() + 15);
    const dueDate = dueDateObj.toISOString().slice(0, 10);

    const [inv] = await tx
      .insert(invoices)
      .values({
        invoiceNo,
        financialYear: fy,
        sequenceNo: seqNo,
        orderId: order.id,
        customerId: customer.id,
        placeOfSupplyState: customer.stateName,
        placeOfSupplyCode: customer.stateCode,
        isInterState,
        taxableValuePaisa: totalTaxable,
        cgstPaisa: totalCgst,
        sgstPaisa: totalSgst,
        igstPaisa: totalIgst,
        totalAmountPaisa: totalAmount,
        paidAmountPaisa: 0,
        status: 'posted',
        issuedById: actor.id,
        dueDate,
      })
      .returning();

    for (const il of invLinePayloads) {
      await tx.insert(invoiceItems).values({
        invoiceId: inv.id,
        ...il,
      });
    }

    await tx
      .update(companySettings)
      .set({ nextInvoiceSeq: seqNo + 1, updatedAt: new Date() })
      .where(eq(companySettings.id, Number(cs.id)));

    await tx
      .update(orders)
      .set({
        status: 'invoiced',
        invoicedAt: new Date(),
        version: order.version + 1,
      })
      .where(and(eq(orders.id, order.id), eq(orders.version, order.version)));

    await recordAudit(tx, {
      entityType: 'invoice',
      entityId: inv.id,
      entityRef: inv.invoiceNo,
      action: 'invoice_created',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: {
        invoiceNo: inv.invoiceNo,
        orderNo: order.orderNo,
        taxableValuePaisa: totalTaxable,
        cgstPaisa: totalCgst,
        sgstPaisa: totalSgst,
        igstPaisa: totalIgst,
        totalAmountPaisa: totalAmount,
      },
      note: `Issued GST invoice ${inv.invoiceNo} (${isInterState ? 'IGST' : 'CGST+SGST'}) for ${customer.name}`,
    });

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_invoiced',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      note: `Invoice ${inv.invoiceNo} raised`,
    });

    return inv;
  });
}

export async function recordDispatch(
  actor: AuthenticatedUser,
  invoiceId: number,
  input: {
    vehicleNo: string;
    driverName?: string;
    notes?: string;
    expectedOrderVersion: number;
  }
) {
  if (!input.vehicleNo.trim()) throw new Error('Vehicle number is required for dispatch.');

  return await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
    if (!inv || inv.status !== 'posted') {
      throw new Error('Posted invoice not found.');
    }
    const existingDisp = await tx.select().from(dispatches).where(eq(dispatches.invoiceId, inv.id)).limit(1);
    if (existingDisp.length > 0) {
      throw new Error('This invoice has already been dispatched.');
    }

    const [order] = await tx.select().from(orders).where(eq(orders.id, inv.orderId)).limit(1);
    if (!order) throw new Error('Linked order not found.');
    if (order.version !== input.expectedOrderVersion) {
      throw new Error('CONFLICT: Order was modified by another user.');
    }
    if (order.status !== 'invoiced') {
      throw new Error('Only invoiced orders can be dispatched.');
    }

    const maxRes = await tx.select({ maxId: sql<string>`COALESCE(MAX(${dispatches.id}), 0)` }).from(dispatches);
    const nextNum = Number(maxRes[0]?.maxId ?? 0) + 1;
    const dispatchNo = `DSP-${new Date().getFullYear()}-${String(nextNum).padStart(4, '0')}`;

    const [disp] = await tx
      .insert(dispatches)
      .values({
        dispatchNo,
        invoiceId: inv.id,
        orderId: order.id,
        vehicleNo: input.vehicleNo.trim().toUpperCase(),
        driverName: input.driverName?.trim() ?? '',
        notes: input.notes?.trim() ?? '',
        dispatchedById: actor.id,
      })
      .returning();

    const orderResRows = await tx
      .select()
      .from(stockReservations)
      .where(and(eq(stockReservations.orderId, order.id), eq(stockReservations.status, 'active')));
    const resByItem = new Map<number, number>();
    for (const r of orderResRows) {
      resByItem.set(r.itemId, (resByItem.get(r.itemId) ?? 0) + r.reservedQtyMilli);
    }

    const invLines = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, inv.id));
    for (const il of invLines) {
      const [item] = await tx.select().from(items).where(eq(items.id, il.itemId)).limit(1);
      if (!item) continue;
      const qtyOutMilli = il.qtyPackets * 1000 * item.unitScaleToBase;
      const reservedForOrderMilli = resByItem.get(item.id) ?? 0;
      await postStockOutward(tx, {
        itemId: item.id,
        qtyOutMilli,
        movementType: 'sale_dispatch',
        sourceType: 'dispatch',
        sourceId: disp.id,
        sourceRef: `${disp.dispatchNo} (${inv.invoiceNo})`,
        notes: `Dispatched via ${disp.vehicleNo} against ${inv.invoiceNo}`,
        createdById: actor.id,
        allowReservedFulfillment: true,
        reservedToFulfillMilli: reservedForOrderMilli,
      });
    }

    await tx
      .update(stockReservations)
      .set({ status: 'fulfilled', updatedAt: new Date() })
      .where(and(eq(stockReservations.orderId, order.id), eq(stockReservations.status, 'active')));

    await tx
      .update(orders)
      .set({
        status: 'dispatched',
        dispatchedAt: new Date(),
        version: order.version + 1,
      })
      .where(and(eq(orders.id, order.id), eq(orders.version, order.version)));

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_dispatched',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: { dispatchNo: disp.dispatchNo, vehicleNo: disp.vehicleNo },
      note: `Dispatched ${order.orderNo} (${inv.invoiceNo}) via ${disp.vehicleNo}`,
    });

    await recordAudit(tx, {
      entityType: 'invoice',
      entityId: inv.id,
      entityRef: inv.invoiceNo,
      action: 'invoice_dispatched',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      note: `Dispatched ${disp.dispatchNo} (${disp.vehicleNo})`,
    });

    return disp;
  });
}

export async function recordPayment(
  actor: AuthenticatedUser,
  input: {
    invoiceId: number;
    amountRupees: string;
    paymentMode: 'cash' | 'upi' | 'neft' | 'cheque';
    referenceNo?: string;
    paymentDate?: string;
  }
) {
  return await db.transaction(async (tx) => {
    const lockedInv = await tx.execute(
      sql`SELECT id, invoice_no, customer_id, total_amount_paisa, paid_amount_paisa, status FROM invoices WHERE id = ${input.invoiceId} FOR UPDATE`
    );
    if (lockedInv.rows.length === 0) throw new Error('Invoice not found.');
    const inv = lockedInv.rows[0] as Record<string, unknown>;
    if (inv.status !== 'posted') {
      throw new Error('Cannot record payment against a cancelled invoice.');
    }

    const amountPaisa = rupeesInputToPaisa(input.amountRupees);
    if (amountPaisa <= 0) throw new Error('Payment amount must be positive.');

    const outstanding = Number(inv.total_amount_paisa) - Number(inv.paid_amount_paisa);
    if (amountPaisa > outstanding) {
      throw new Error(
        `Payment ₹${(amountPaisa / 100).toFixed(2)} exceeds invoice balance ₹${(outstanding / 100).toFixed(2)}.`
      );
    }

    const maxRes = await tx.select({ maxId: sql<string>`COALESCE(MAX(${payments.id}), 0)` }).from(payments);
    const nextNum = Number(maxRes[0]?.maxId ?? 0) + 1;
    const receiptNo = `RCPT-${new Date().getFullYear()}-${String(nextNum).padStart(4, '0')}`;
    const paymentDate = input.paymentDate || new Date().toISOString().slice(0, 10);

    const [pay] = await tx
      .insert(payments)
      .values({
        receiptNo,
        customerId: Number(inv.customer_id),
        invoiceId: Number(inv.id),
        amountPaisa,
        paymentMode: input.paymentMode,
        referenceNo: input.referenceNo?.trim() ?? '',
        status: 'posted',
        recordedById: actor.id,
        paymentDate,
      })
      .returning();

    await tx
      .update(invoices)
      .set({ paidAmountPaisa: Number(inv.paid_amount_paisa) + amountPaisa })
      .where(eq(invoices.id, Number(inv.id)));

    await recordAudit(tx, {
      entityType: 'invoice',
      entityId: Number(inv.id),
      entityRef: String(inv.invoice_no),
      action: 'payment_recorded',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: { receiptNo, amountPaisa, paymentMode: input.paymentMode },
      note: `Recorded payment ${receiptNo} of ₹${(amountPaisa / 100).toFixed(2)} (${input.paymentMode})`,
    });

    return pay;
  });
}

export async function reversePayment(
  actor: AuthenticatedUser,
  paymentId: number,
  reason: string
) {
  if (!reason.trim()) throw new Error('Reversal reason is required.');

  return await db.transaction(async (tx) => {
    const [pay] = await tx.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
    if (!pay) throw new Error('Payment not found.');
    if (pay.status === 'reversed') throw new Error('Payment is already reversed.');

    const lockedInv = await tx.execute(
      sql`SELECT id, invoice_no, paid_amount_paisa FROM invoices WHERE id = ${pay.invoiceId} FOR UPDATE`
    );
    const inv = lockedInv.rows[0] as Record<string, unknown>;

    const [updatedPay] = await tx
      .update(payments)
      .set({
        status: 'reversed',
        reversalReason: reason.trim(),
        reversedById: actor.id,
        reversedAt: new Date(),
      })
      .where(eq(payments.id, pay.id))
      .returning();

    await tx
      .update(invoices)
      .set({ paidAmountPaisa: Math.max(0, Number(inv.paid_amount_paisa) - pay.amountPaisa) })
      .where(eq(invoices.id, pay.invoiceId));

    await recordAudit(tx, {
      entityType: 'invoice',
      entityId: pay.invoiceId,
      entityRef: String(inv.invoice_no),
      action: 'payment_reversed',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: { receiptNo: pay.receiptNo, amountPaisa: pay.amountPaisa, reason: reason.trim() },
      note: `Reversed payment ${pay.receiptNo} (₹${(pay.amountPaisa / 100).toFixed(2)}): ${reason.trim()}`,
    });

    return updatedPay;
  });
}

export async function cancelInvoiceWithCreditNote(
  actor: AuthenticatedUser,
  invoiceId: number,
  reason: string,
  expectedVersion: number
) {
  if (!reason.trim()) throw new Error('Cancellation reason is required for credit note.');

  return await db.transaction(async (tx) => {
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
    if (!inv) throw new Error('Invoice not found.');
    if (inv.version !== expectedVersion) {
      throw new Error('CONFLICT: Invoice was modified by another user.');
    }
    if (inv.status === 'cancelled') throw new Error('Invoice is already cancelled.');

    // Payments must be reversed first!
    if (inv.paidAmountPaisa > 0) {
      throw new Error(
        `Payments totalling ₹${(inv.paidAmountPaisa / 100).toFixed(2)} are posted on ${inv.invoiceNo}. Reverse all payments before cancelling this invoice.`
      );
    }

    const [order] = await tx.select().from(orders).where(eq(orders.id, inv.orderId)).limit(1);
    if (!order) throw new Error('Linked order not found.');

    const lockedSettings = await tx.execute(
      sql`SELECT id, current_financial_year, next_credit_note_seq FROM company_settings LIMIT 1 FOR UPDATE`
    );
    const cs = lockedSettings.rows[0] as Record<string, unknown>;
    const fy = String(cs.current_financial_year);
    const seqNo = Number(cs.next_credit_note_seq);
    const creditNoteNo = `CN/${fy}/${String(seqNo).padStart(4, '0')}`;

    const wasDispatched = order.status === 'dispatched';

    const [cn] = await tx
      .insert(creditNotes)
      .values({
        creditNoteNo,
        financialYear: fy,
        sequenceNo: seqNo,
        invoiceId: inv.id,
        customerId: inv.customerId,
        reason: reason.trim(),
        taxableValuePaisa: inv.taxableValuePaisa,
        cgstPaisa: inv.cgstPaisa,
        sgstPaisa: inv.sgstPaisa,
        igstPaisa: inv.igstPaisa,
        totalAmountPaisa: inv.totalAmountPaisa,
        goodsReturnedToStock: wasDispatched,
        issuedById: actor.id,
      })
      .returning();

    await tx
      .update(companySettings)
      .set({ nextCreditNoteSeq: seqNo + 1, updatedAt: new Date() })
      .where(eq(companySettings.id, Number(cs.id)));

    if (wasDispatched) {
      // Return dispatched goods back to finished stock
      const invLines = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, inv.id));
      for (const il of invLines) {
        const [item] = await tx.select().from(items).where(eq(items.id, il.itemId)).limit(1);
        if (!item) continue;
        const bal = await lockAndGetItemBalance(tx, item.id);
        const rate = bal.weightedAvgRatePaisa || item.openingCostPaisa || 2885;
        await postStockInward(tx, {
          itemId: item.id,
          qtyInMilli: il.qtyPackets * 1000 * item.unitScaleToBase,
          unitCostPaisaPerDisplay: rate,
          totalValuePaisa: il.qtyPackets * rate,
          movementType: 'credit_note_return',
          sourceType: 'credit_note',
          sourceId: cn.id,
          sourceRef: `${cn.creditNoteNo} (${inv.invoiceNo})`,
          notes: `Full return from cancelled dispatched invoice ${inv.invoiceNo}`,
          createdById: actor.id,
        });
      }
    } else {
      // Release reserved stock if invoiced but not yet dispatched
      await tx
        .update(stockReservations)
        .set({ status: 'released', updatedAt: new Date() })
        .where(and(eq(stockReservations.orderId, order.id), eq(stockReservations.status, 'active')));
    }

    await tx
      .update(invoices)
      .set({
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelReason: reason.trim(),
        version: inv.version + 1,
      })
      .where(and(eq(invoices.id, inv.id), eq(invoices.version, inv.version)));

    await tx
      .update(orders)
      .set({ status: 'cancelled', version: order.version + 1 })
      .where(eq(orders.id, order.id));

    await recordAudit(tx, {
      entityType: 'invoice',
      entityId: inv.id,
      entityRef: inv.invoiceNo,
      action: 'invoice_cancelled_credit_note',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      afterJson: { creditNoteNo, goodsReturnedToStock: wasDispatched, reason: reason.trim() },
      note: `Cancelled ${inv.invoiceNo} via Credit Note ${creditNoteNo}${wasDispatched ? ' (goods returned to stock)' : ''}`,
    });

    await recordAudit(tx, {
      entityType: 'order',
      entityId: order.id,
      entityRef: order.orderNo,
      action: 'order_cancelled',
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role,
      note: `Order cancelled via Credit Note ${creditNoteNo}: ${reason.trim()}`,
    });

    return cn;
  });
}

export async function getOrdersList(actor: AuthenticatedUser) {
  const allOrders =
    actor.role === 'salesman'
      ? await db
          .select({
            id: orders.id,
            orderNo: orders.orderNo,
            clientOrderId: orders.clientOrderId,
            customerId: orders.customerId,
            customerName: customers.name,
            customerState: customers.stateName,
            customerStateCode: customers.stateCode,
            salesmanId: orders.salesmanId,
            salesmanName: users.fullName,
            status: orders.status,
            parentOrderId: orders.parentOrderId,
            totalTaxablePaisa: orders.totalTaxablePaisa,
            totalGstPaisa: orders.totalGstPaisa,
            totalAmountPaisa: orders.totalAmountPaisa,
            rejectionReason: orders.rejectionReason,
            holdReason: orders.holdReason,
            adminNotes: orders.adminNotes,
            createdOffline: orders.createdOffline,
            syncedAt: orders.syncedAt,
            createdAt: orders.createdAt,
            approvedAt: orders.approvedAt,
            invoicedAt: orders.invoicedAt,
            dispatchedAt: orders.dispatchedAt,
            version: orders.version,
          })
          .from(orders)
          .innerJoin(customers, eq(orders.customerId, customers.id))
          .innerJoin(users, eq(orders.salesmanId, users.id))
          .where(eq(orders.salesmanId, actor.id))
          .orderBy(desc(orders.id))
      : await db
          .select({
            id: orders.id,
            orderNo: orders.orderNo,
            clientOrderId: orders.clientOrderId,
            customerId: orders.customerId,
            customerName: customers.name,
            customerState: customers.stateName,
            customerStateCode: customers.stateCode,
            salesmanId: orders.salesmanId,
            salesmanName: users.fullName,
            status: orders.status,
            parentOrderId: orders.parentOrderId,
            totalTaxablePaisa: orders.totalTaxablePaisa,
            totalGstPaisa: orders.totalGstPaisa,
            totalAmountPaisa: orders.totalAmountPaisa,
            rejectionReason: orders.rejectionReason,
            holdReason: orders.holdReason,
            adminNotes: orders.adminNotes,
            createdOffline: orders.createdOffline,
            syncedAt: orders.syncedAt,
            createdAt: orders.createdAt,
            approvedAt: orders.approvedAt,
            invoicedAt: orders.invoicedAt,
            dispatchedAt: orders.dispatchedAt,
            version: orders.version,
          })
          .from(orders)
          .innerJoin(customers, eq(orders.customerId, customers.id))
          .innerJoin(users, eq(orders.salesmanId, users.id))
          .orderBy(desc(orders.id));

  const lines = await db
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      itemId: orderItems.itemId,
      itemName: items.name,
      sku: items.sku,
      packetsPerCarton: items.packetsPerCarton,
      orderedPackets: orderItems.orderedPackets,
      approvedPackets: orderItems.approvedPackets,
      orderUnit: orderItems.orderUnit,
      inputQty: orderItems.inputQty,
      unitPricePaisa: orderItems.unitPricePaisa,
      originalPackets: orderItems.originalPackets,
      originalUnitPricePaisa: orderItems.originalUnitPricePaisa,
      lineTaxablePaisa: orderItems.lineTaxablePaisa,
      gstRateBps: orderItems.gstRateBps,
    })
    .from(orderItems)
    .innerJoin(items, eq(orderItems.itemId, items.id));

  const linesByOrder = new Map<number, typeof lines>();
  for (const l of lines) {
    const arr = linesByOrder.get(l.orderId) ?? [];
    arr.push(l);
    linesByOrder.set(l.orderId, arr);
  }

  return allOrders.map((o) => ({
    ...o,
    lines: linesByOrder.get(o.id) ?? [],
  }));
}

export async function getInvoicesList() {
  const invRows = await db
    .select({
      id: invoices.id,
      invoiceNo: invoices.invoiceNo,
      financialYear: invoices.financialYear,
      sequenceNo: invoices.sequenceNo,
      orderId: invoices.orderId,
      orderNo: orders.orderNo,
      orderStatus: orders.status,
      orderVersion: orders.version,
      customerId: invoices.customerId,
      customerName: customers.name,
      customerGstin: customers.gstin,
      customerAddress: customers.address,
      customerPhone: customers.phone,
      placeOfSupplyState: invoices.placeOfSupplyState,
      placeOfSupplyCode: invoices.placeOfSupplyCode,
      isInterState: invoices.isInterState,
      taxableValuePaisa: invoices.taxableValuePaisa,
      cgstPaisa: invoices.cgstPaisa,
      sgstPaisa: invoices.sgstPaisa,
      igstPaisa: invoices.igstPaisa,
      totalAmountPaisa: invoices.totalAmountPaisa,
      paidAmountPaisa: invoices.paidAmountPaisa,
      status: invoices.status,
      issuedAt: invoices.issuedAt,
      dueDate: invoices.dueDate,
      cancelledAt: invoices.cancelledAt,
      cancelReason: invoices.cancelReason,
      version: invoices.version,
    })
    .from(invoices)
    .innerJoin(orders, eq(invoices.orderId, orders.id))
    .innerJoin(customers, eq(invoices.customerId, customers.id))
    .orderBy(desc(invoices.id));

  const invLines = await db
    .select({
      id: invoiceItems.id,
      invoiceId: invoiceItems.invoiceId,
      itemId: invoiceItems.itemId,
      itemName: items.name,
      hsnCode: invoiceItems.hsnCode,
      qtyPackets: invoiceItems.qtyPackets,
      unitPricePaisa: invoiceItems.unitPricePaisa,
      taxableValuePaisa: invoiceItems.taxableValuePaisa,
      gstRateBps: invoiceItems.gstRateBps,
      cgstPaisa: invoiceItems.cgstPaisa,
      sgstPaisa: invoiceItems.sgstPaisa,
      igstPaisa: invoiceItems.igstPaisa,
      totalPaisa: invoiceItems.totalPaisa,
    })
    .from(invoiceItems)
    .innerJoin(items, eq(invoiceItems.itemId, items.id));

  const linesByInv = new Map<number, typeof invLines>();
  for (const l of invLines) {
    const arr = linesByInv.get(l.invoiceId) ?? [];
    arr.push(l);
    linesByInv.set(l.invoiceId, arr);
  }

  const allDispatches = await db.select().from(dispatches);
  const dispByInv = new Map(allDispatches.map((d) => [d.invoiceId, d]));

  const allCns = await db.select().from(creditNotes);
  const cnByInv = new Map(allCns.map((c) => [c.invoiceId, c]));

  return invRows.map((inv) => ({
    ...inv,
    outstandingPaisa: inv.status === 'cancelled' ? 0 : inv.totalAmountPaisa - inv.paidAmountPaisa,
    lines: linesByInv.get(inv.id) ?? [],
    dispatch: dispByInv.get(inv.id) ?? null,
    creditNote: cnByInv.get(inv.id) ?? null,
  }));
}
