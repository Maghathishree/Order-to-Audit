import { eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLogs,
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
  productionMaterials,
  productionRuns,
  purchaseItems,
  purchases,
  recipeIngredients,
  recipes,
  stockLedger,
  stockReservations,
  suppliers,
  users,
} from './schema.ts';
import { hashPassword } from '../middleware/auth.ts';
import { displayQtyToMilli } from '../lib/math.ts';

export const DEMO_PASSWORD = 'demo1234';

export const DEMO_USERS = [
  {
    uid: 'demo-salesman-a',
    username: 'salesman_a',
    email: 'salesman1@kaverisnacks.in',
    fullName: 'Salesman1',
    role: 'salesman',
    phone: '+91 98401 11001',
    assignedRegion: 'Tamil Nadu',
  },
  {
    uid: 'demo-salesman-b',
    username: 'salesman_b',
    email: 'salesman2@kaverisnacks.in',
    fullName: 'Salesman2',
    role: 'salesman',
    phone: '+91 98401 11002',
    assignedRegion: 'Karnataka',
  },
  {
    uid: 'demo-admin',
    username: 'admin',
    email: 'admin@kaverisnacks.in',
    fullName: 'Admin',
    role: 'admin',
    phone: '+91 98401 11003',
    assignedRegion: 'Factory Desk',
  },
  {
    uid: 'demo-production',
    username: 'production',
    email: 'production@kaverisnacks.in',
    fullName: 'Production',
    role: 'production',
    phone: '+91 98401 11004',
    assignedRegion: 'Production Floor',
  },
  {
    uid: 'demo-accountant',
    username: 'accountant',
    email: 'auditor@kaverisnacks.in',
    fullName: 'Auditor',
    role: 'accountant',
    phone: '+91 98401 11005',
    assignedRegion: 'Audit & Accounts',
  },
  {
    uid: 'demo-owner',
    username: 'owner',
    email: 'owner@kaverisnacks.in',
    fullName: 'Owner',
    role: 'owner',
    phone: '+91 98401 11006',
    assignedRegion: 'All Regions',
  },
];

export async function ensureSeeded(forceReset = false) {
  if (!forceReset) {
    const [existingSettings, existingUsers, existingItems, existingCusts, existingSups, existingRecs] =
      await Promise.all([
        db.select({ id: companySettings.id }).from(companySettings).limit(1),
        db
          .select({ id: users.id, username: users.username, fullName: users.fullName, email: users.email })
          .from(users),
        db.select({ id: items.id }).from(items),
        db.select({ id: customers.id }).from(customers),
        db.select({ id: suppliers.id }).from(suppliers),
        db.select({ id: recipes.id }).from(recipes),
      ]);

    const userMap = new Map(existingUsers.map((u) => [u.username, u]));
    const allDemoUsersPresent = DEMO_USERS.every((du) => {
      const matched = userMap.get(du.username);
      return matched && matched.fullName === du.fullName && matched.email === du.email;
    });

    if (
      existingSettings.length > 0 &&
      allDemoUsersPresent &&
      existingItems.length >= 8 &&
      existingCusts.length >= 4 &&
      existingSups.length >= 3 &&
      existingRecs.length >= 3
    ) {
      return { seeded: false, message: 'Database already initialized (existing data preserved).' };
    }

    return await db.transaction(async (tx) => {
      // Non-destructive, idempotent master data bootstrap.
      // NEVER deletes or wipes existing transactions/orders/stock.
      const existingSettings = await tx.select().from(companySettings).limit(1);
      if (existingSettings.length === 0) {
        await tx.insert(companySettings).values({
          companyName: 'Kaveri Heritage Foods Pvt. Ltd.',
          gstin: '33AAACK4829L1Z5',
          stateName: 'Tamil Nadu',
          stateCode: '33',
          address: 'Plot 14, SIDCO Industrial Estate, Tiruchirappalli, Tamil Nadu 620015',
          phone: '+91 431 244 8810',
          email: 'billing@kaverisnacks.in',
          varianceToleranceBps: 300,
          currentFinancialYear: '2026-27',
          nextInvoiceSeq: 1,
          nextCreditNoteSeq: 1,
        });
      }

      const pwdHash = hashPassword(DEMO_PASSWORD);
      const userIdByUsername: Record<string, number> = {};
      for (const u of DEMO_USERS) {
        const [matched] = await tx
          .select()
          .from(users)
          .where(eq(users.username, u.username))
          .limit(1);
        if (matched) {
          userIdByUsername[u.username] = matched.id;
          if (matched.fullName !== u.fullName || matched.email !== u.email) {
            await tx
              .update(users)
              .set({ fullName: u.fullName, email: u.email, updatedAt: new Date() })
              .where(eq(users.id, matched.id));
            await tx
              .update(auditLogs)
              .set({ actorName: u.fullName })
              .where(eq(auditLogs.actorId, matched.id));
          }
        } else {
          const [inserted] = await tx
            .insert(users)
            .values({
              uid: u.uid,
              username: u.username,
              email: u.email,
              fullName: u.fullName,
              role: u.role,
              passwordHash: pwdHash,
              phone: u.phone,
              assignedRegion: u.assignedRegion,
              isActive: true,
            })
            .returning();
          userIdByUsername[u.username] = inserted.id;
        }
      }

      const defaultCustomers = [
        {
          code: 'CUST-RET-A',
          name: 'Retailer A (Trichy Retail Stores)',
          customerType: 'retailer',
          gstin: '33AABCS1429B1Z2',
          stateName: 'Tamil Nadu',
          stateCode: '33',
          address: '42 Big Bazaar Street, Tiruchirappalli, TN 620008',
          phone: '+91 98422 44010',
          assignedSalesmanId: userIdByUsername['salesman_a'],
          creditLimitPaisa: 5000000,
        },
        {
          code: 'CUST-DIST-B',
          name: 'Distributor B (Deccan Snack Traders)',
          customerType: 'distributor',
          gstin: '29AABCD7812K1Z8',
          stateName: 'Karnataka',
          stateCode: '29',
          address: '18 APMC Yard, Yeshwanthpur, Bengaluru, KA 560022',
          phone: '+91 98450 88220',
          assignedSalesmanId: userIdByUsername['salesman_b'],
          creditLimitPaisa: 15000000,
        },
        {
          code: 'CUST-RET-C',
          name: 'Anandha Super Market',
          customerType: 'retailer',
          gstin: '33AADCA9011M1Z4',
          stateName: 'Tamil Nadu',
          stateCode: '33',
          address: '105 Salai Road, Woraiyur, Tiruchirappalli, TN 620003',
          phone: '+91 98424 19001',
          assignedSalesmanId: userIdByUsername['salesman_a'],
          creditLimitPaisa: 4000000,
        },
        {
          code: 'CUST-DIST-D',
          name: 'Cauvery Wholesale Mart',
          customerType: 'distributor',
          gstin: '29AABCC5541P1Z9',
          stateName: 'Karnataka',
          stateCode: '29',
          address: '92 KR Market Road, Mysuru, KA 570001',
          phone: '+91 98455 77112',
          assignedSalesmanId: userIdByUsername['salesman_b'],
          creditLimitPaisa: 12000000,
        },
      ];

      const customerIdByCode: Record<string, number> = {};
      for (const c of defaultCustomers) {
        const [existing] = await tx
          .select()
          .from(customers)
          .where(eq(customers.code, c.code))
          .limit(1);
        if (existing) {
          customerIdByCode[c.code] = existing.id;
        } else {
          const [inserted] = await tx.insert(customers).values(c).returning();
          customerIdByCode[c.code] = inserted.id;
        }
      }

      const defaultSuppliers = [
        {
          code: 'SUP-MILL-01',
          name: 'Kongu Agro Flour Mills',
          gstin: '33AAACK9182D1Z3',
          stateName: 'Tamil Nadu',
          stateCode: '33',
          address: 'Perundurai Industrial Park, Erode, TN 638052',
          phone: '+91 94430 22110',
        },
        {
          code: 'SUP-OIL-02',
          name: 'Vellore Cold-Press Oils',
          gstin: '33AABCV4401E1Z7',
          stateName: 'Tamil Nadu',
          stateCode: '33',
          address: 'Katpadi Main Road, Vellore, TN 632007',
          phone: '+91 94432 55009',
        },
        {
          code: 'SUP-PKG-03',
          name: 'Madurai FlexiPack & Cartons',
          gstin: '33AAACM6612R1Z1',
          stateName: 'Tamil Nadu',
          stateCode: '33',
          address: 'Kappalur Industrial Estate, Madurai, TN 625008',
          phone: '+91 94421 77880',
        },
      ];
      for (const s of defaultSuppliers) {
        const [existing] = await tx
          .select()
          .from(suppliers)
          .where(eq(suppliers.code, s.code))
          .limit(1);
        if (!existing) {
          await tx.insert(suppliers).values(s);
        }
      }

      const defaultRecipes = [
        {
          code: 'BOM-MURUKKU-01',
          name: 'Classic Butter & Rice Murukku Dough',
          productFamily: 'Murukku',
          expectedBatchWeightGrams: 40000,
          notes: 'Standard 40 kg flour batch yields 40,000 g finished murukku (200 x 200 g packets or 80 x 500 g packets).',
        },
        {
          code: 'BOM-MIXTURE-01',
          name: 'Madras Spice Mixture Blend',
          productFamily: 'Mixture',
          expectedBatchWeightGrams: 30000,
          notes: 'Optional demo BOM for Mixture 200 g (150 packets per 30 kg batch).',
        },
        {
          code: 'BOM-BANANA-01',
          name: 'Nendran Banana Chips Batch',
          productFamily: 'Chips',
          expectedBatchWeightGrams: 20000,
          notes: 'Optional demo BOM for Banana Chips 200 g (100 packets per 20 kg batch).',
        },
      ];
      const recipeIdByCode: Record<string, number> = {};
      const newlyInsertedRecipes = new Set<string>();
      for (const r of defaultRecipes) {
        const [existing] = await tx
          .select()
          .from(recipes)
          .where(eq(recipes.code, r.code))
          .limit(1);
        if (existing) {
          recipeIdByCode[r.code] = existing.id;
        } else {
          const [inserted] = await tx.insert(recipes).values(r).returning();
          recipeIdByCode[r.code] = inserted.id;
          newlyInsertedRecipes.add(r.code);
        }
      }

      const ensureItem = async (vals: typeof items.$inferInsert) => {
        const [existing] = await tx
          .select()
          .from(items)
          .where(eq(items.sku, vals.sku))
          .limit(1);
        if (existing) return existing;
        const [inserted] = await tx.insert(items).values(vals).returning();
        return inserted;
      };

      const flour = await ensureItem({
        sku: 'RM-FLOUR',
        name: 'Flour (Rice & Urad Blend)',
        category: 'raw_material',
        baseUnit: 'g',
        displayUnit: 'kg',
        unitScaleToBase: 1000,
        hsnCode: '11029090',
        gstRateBps: 0,
        reorderLevelMilli: displayQtyToMilli('50', 1000),
        standardRatePaisa: 4200,
        isBenchmarkItem: true,
      });
      const oil = await ensureItem({
        sku: 'RM-OIL',
        name: 'Cooking Oil',
        category: 'raw_material',
        baseUnit: 'ml',
        displayUnit: 'litre',
        unitScaleToBase: 1000,
        hsnCode: '15121910',
        gstRateBps: 500,
        reorderLevelMilli: displayQtyToMilli('15', 1000),
        standardRatePaisa: 14000,
        isBenchmarkItem: true,
      });
      const spice = await ensureItem({
        sku: 'RM-SPICE',
        name: 'Salt and Spice Mix',
        category: 'raw_material',
        baseUnit: 'g',
        displayUnit: 'kg',
        unitScaleToBase: 1000,
        hsnCode: '09109990',
        gstRateBps: 500,
        reorderLevelMilli: displayQtyToMilli('2', 1000),
        standardRatePaisa: 20000,
        isBenchmarkItem: true,
      });
      const pouch200 = await ensureItem({
        sku: 'PKG-POUCH-200',
        name: '200 g Pouch',
        category: 'packaging',
        baseUnit: 'piece',
        displayUnit: 'piece',
        unitScaleToBase: 1,
        hsnCode: '39232100',
        gstRateBps: 1800,
        reorderLevelMilli: displayQtyToMilli('250', 1),
        standardRatePaisa: 250,
        isBenchmarkItem: true,
      });
      const carton20 = await ensureItem({
        sku: 'PKG-CARTON-20',
        name: 'Carton (20 Packets)',
        category: 'packaging',
        baseUnit: 'piece',
        displayUnit: 'piece',
        unitScaleToBase: 1,
        hsnCode: '48191010',
        gstRateBps: 1200,
        reorderLevelMilli: displayQtyToMilli('15', 1),
        standardRatePaisa: 1500,
        isBenchmarkItem: true,
      });
      const murukku200 = await ensureItem({
        sku: 'FG-MUR-200G',
        name: 'Murukku 200 g',
        category: 'finished_good',
        productCategory: 'Traditional Snacks',
        baseUnit: 'piece',
        displayUnit: 'packet',
        unitScaleToBase: 1,
        hsnCode: '21069099',
        gstRateBps: 500,
        reorderLevelMilli: displayQtyToMilli('60', 1),
        standardRatePaisa: 5000,
        packWeightGrams: 200,
        packetsPerCarton: 20,
        recipeId: recipeIdByCode['BOM-MURUKKU-01'],
        pouchItemId: pouch200.id,
        cartonItemId: carton20.id,
        openingCostPaisa: 2885,
        isBenchmarkItem: true,
      });
      const mixture200 = await ensureItem({
        sku: 'FG-MIX-200G',
        name: 'Mixture 200 g',
        category: 'finished_good',
        productCategory: 'Namkeen & Mixtures',
        baseUnit: 'piece',
        displayUnit: 'packet',
        unitScaleToBase: 1,
        hsnCode: '21069099',
        gstRateBps: 500,
        reorderLevelMilli: 0,
        standardRatePaisa: 5500,
        packWeightGrams: 200,
        packetsPerCarton: 20,
        recipeId: recipeIdByCode['BOM-MIXTURE-01'],
        pouchItemId: pouch200.id,
        cartonItemId: carton20.id,
        openingCostPaisa: 0,
        isBenchmarkItem: false,
      });
      const banana200 = await ensureItem({
        sku: 'FG-BAN-200G',
        name: 'Banana Chips 200 g',
        category: 'finished_good',
        productCategory: 'Chips & Crisps',
        baseUnit: 'piece',
        displayUnit: 'packet',
        unitScaleToBase: 1,
        hsnCode: '20081940',
        gstRateBps: 1200,
        reorderLevelMilli: 0,
        standardRatePaisa: 6000,
        packWeightGrams: 200,
        packetsPerCarton: 20,
        recipeId: recipeIdByCode['BOM-BANANA-01'],
        pouchItemId: pouch200.id,
        cartonItemId: carton20.id,
        openingCostPaisa: 0,
        isBenchmarkItem: false,
      });

      const ensureRecipeIngredients = async (
        code: string,
        ings: Array<{ itemId: number; qtyMilliPerBatch: number; unitLabel: string; notes: string }>
      ) => {
        const recId = recipeIdByCode[code];
        if (!recId) return;
        const existing = await tx
          .select()
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, recId))
          .limit(1);
        if (existing.length === 0 || newlyInsertedRecipes.has(code)) {
          if (existing.length === 0) {
            await tx.insert(recipeIngredients).values(ings.map((i) => ({ recipeId: recId, ...i })));
          }
        }
      };

      await ensureRecipeIngredients('BOM-MURUKKU-01', [
        { itemId: flour.id, qtyMilliPerBatch: displayQtyToMilli('40', 1000), unitLabel: 'kg', notes: 'Primary flour base' },
        { itemId: oil.id, qtyMilliPerBatch: displayQtyToMilli('10', 1000), unitLabel: 'litre', notes: 'Frying & dough shortening' },
        { itemId: spice.id, qtyMilliPerBatch: displayQtyToMilli('1.2', 1000), unitLabel: 'kg', notes: 'Salt, sesame, asafoetida & cumin blend' },
      ]);
      await ensureRecipeIngredients('BOM-MIXTURE-01', [
        { itemId: flour.id, qtyMilliPerBatch: displayQtyToMilli('24', 1000), unitLabel: 'kg', notes: 'Sev & boondi gram flour blend' },
        { itemId: oil.id, qtyMilliPerBatch: displayQtyToMilli('7', 1000), unitLabel: 'litre', notes: 'Frying oil' },
        { itemId: spice.id, qtyMilliPerBatch: displayQtyToMilli('1.5', 1000), unitLabel: 'kg', notes: 'Curry leaf, chili & salt seasoning' },
      ]);
      await ensureRecipeIngredients('BOM-BANANA-01', [
        { itemId: oil.id, qtyMilliPerBatch: displayQtyToMilli('6', 1000), unitLabel: 'litre', notes: 'Deep-frying oil' },
        { itemId: spice.id, qtyMilliPerBatch: displayQtyToMilli('0.6', 1000), unitLabel: 'kg', notes: 'Turmeric & pepper-salt sprinkle' },
      ]);

      let [defList] = await tx
        .select()
        .from(priceLists)
        .where(eq(priceLists.isDefault, true))
        .limit(1);
      if (!defList) {
        [defList] = await tx
          .insert(priceLists)
          .values({
            name: 'Standard Factory Wholesale & Retail List (FY 2026-27)',
            customerType: 'all',
            isDefault: true,
            isActive: true,
          })
          .returning();
      }
      const ensurePli = async (itemId: number, customerId: number | null, pricePaisaPerPacket: number) => {
        const existing = await tx
          .select()
          .from(priceListItems)
          .where(
            customerId === null
              ? sql`${priceListItems.priceListId} = ${defList.id} AND ${priceListItems.itemId} = ${itemId} AND ${priceListItems.customerId} IS NULL`
              : sql`${priceListItems.priceListId} = ${defList.id} AND ${priceListItems.itemId} = ${itemId} AND ${priceListItems.customerId} = ${customerId}`
          )
          .limit(1);
        if (existing.length === 0) {
          await tx.insert(priceListItems).values({
            priceListId: defList.id,
            itemId,
            customerId,
            pricePaisaPerPacket,
            minQtyPackets: 1,
          });
        }
      };
      await ensurePli(murukku200.id, null, 5000);
      await ensurePli(murukku200.id, customerIdByCode['CUST-RET-A'], 5000);
      await ensurePli(murukku200.id, customerIdByCode['CUST-DIST-B'], 5000);
      await ensurePli(mixture200.id, null, 5500);
      await ensurePli(banana200.id, null, 6000);

      // Only seed opening stock ledger if the ledger and core transaction tables are completely empty
      const hasLedger = await tx.select({ id: stockLedger.id }).from(stockLedger).limit(1);
      const hasOrders = await tx.select({ id: orders.id }).from(orders).limit(1);
      const hasPurchases = await tx.select({ id: purchases.id }).from(purchases).limit(1);
      const hasRuns = await tx.select({ id: productionRuns.id }).from(productionRuns).limit(1);
      if (hasLedger.length === 0 && hasOrders.length === 0 && hasPurchases.length === 0 && hasRuns.length === 0) {
        const adminId = userIdByUsername['admin'];
        const openingEntries = [
          {
            itemId: flour.id,
            qtyMilli: displayQtyToMilli('100', 1000),
            unitCost: 4200,
            totalVal: 420000,
            batchNo: 'OPN-FLR-01',
            expiryDate: '2027-05-31',
            notes: 'Opening stock: 100 kg flour @ ₹42/kg',
          },
          {
            itemId: oil.id,
            qtyMilli: displayQtyToMilli('30', 1000),
            unitCost: 14000,
            totalVal: 420000,
            batchNo: 'OPN-OIL-01',
            expiryDate: '2027-08-31',
            notes: 'Opening stock: 30 L cooking oil @ ₹140/L',
          },
          {
            itemId: spice.id,
            qtyMilli: displayQtyToMilli('5', 1000),
            unitCost: 20000,
            totalVal: 100000,
            batchNo: 'OPN-SPC-01',
            expiryDate: '2027-06-30',
            notes: 'Opening stock: 5 kg spice mix @ ₹200/kg',
          },
          {
            itemId: pouch200.id,
            qtyMilli: displayQtyToMilli('500', 1),
            unitCost: 250,
            totalVal: 125000,
            batchNo: 'OPN-PCH-01',
            expiryDate: '',
            notes: 'Opening stock: 500 x 200 g pouches @ ₹2.50/pc',
          },
          {
            itemId: carton20.id,
            qtyMilli: displayQtyToMilli('30', 1),
            unitCost: 1500,
            totalVal: 45000,
            batchNo: 'OPN-CTN-01',
            expiryDate: '',
            notes: 'Opening stock: 30 cartons @ ₹15/pc',
          },
          {
            itemId: murukku200.id,
            qtyMilli: displayQtyToMilli('50', 1),
            unitCost: 2885,
            totalVal: 144250,
            batchNo: 'OPN-FG-01',
            expiryDate: '2027-02-28',
            notes: 'Opening stock: 50 packets Murukku 200 g (valued at standard cost ₹28.85/pkt)',
          },
        ];
        for (const oe of openingEntries) {
          await tx.insert(stockLedger).values({
            itemId: oe.itemId,
            movementType: 'opening',
            qtyDeltaMilli: oe.qtyMilli,
            unitCostPaisaPerDisplay: oe.unitCost,
            valueDeltaPaisa: oe.totalVal,
            sourceType: 'seed',
            sourceId: 0,
            sourceRef: 'OPENING-2026-27',
            batchNo: oe.batchNo,
            expiryDate: oe.expiryDate,
            notes: oe.notes,
            createdById: adminId,
          });
        }
        await tx.insert(auditLogs).values({
          entityType: 'system',
          entityId: 1,
          entityRef: 'OPENING-2026-27',
          action: 'benchmark_master_seeded',
          actorId: adminId,
          actorName: 'Admin',
          actorRole: 'admin',
          note: 'Seeded master data, 6 demo users across 5 roles, and opening stock ledger.',
        });
        return { seeded: true, message: 'Master data and opening stock initialized.' };
      }

      return { seeded: false, message: 'Database already initialized (existing data preserved).' };
    });
  }

  return await db.transaction(async (tx) => {
    // Explicit forceReset === true only (used by test runner)
    await tx.delete(auditLogs);
    await tx.delete(stockReservations);
    await tx.delete(stockLedger);
    await tx.delete(payments);
    await tx.delete(dispatches);
    await tx.delete(creditNotes);
    await tx.delete(invoiceItems);
    await tx.delete(invoices);
    await tx.delete(orderItems);
    await tx.delete(orders);
    await tx.delete(productionMaterials);
    await tx.delete(productionRuns);
    await tx.delete(purchaseItems);
    await tx.delete(purchases);
    await tx.delete(priceListItems);
    await tx.delete(priceLists);
    await tx.delete(recipeIngredients);
    await tx.delete(items);
    await tx.delete(recipes);
    await tx.delete(customers);
    await tx.delete(suppliers);
    await tx.delete(companySettings);
    await tx.delete(users);

    // Reset sequences for predictable IDs
    try {
      await tx.execute(sql`SELECT setval(pg_get_serial_sequence('invoices', 'id'), 1, false)`);
      await tx.execute(sql`SELECT setval(pg_get_serial_sequence('orders', 'id'), 1, false)`);
      await tx.execute(sql`SELECT setval(pg_get_serial_sequence('items', 'id'), 1, false)`);
      await tx.execute(sql`SELECT setval(pg_get_serial_sequence('customers', 'id'), 1, false)`);
      await tx.execute(sql`SELECT setval(pg_get_serial_sequence('users', 'id'), 1, false)`);
    } catch {
      // Ignore if sequences not present on some drivers
    }

    // 1. Company Settings (Factory in Tamil Nadu)
    await tx.insert(companySettings).values({
      companyName: 'Kaveri Heritage Foods Pvt. Ltd.',
      gstin: '33AAACK4829L1Z5',
      stateName: 'Tamil Nadu',
      stateCode: '33',
      address: 'Plot 14, SIDCO Industrial Estate, Tiruchirappalli, Tamil Nadu 620015',
      phone: '+91 431 244 8810',
      email: 'billing@kaverisnacks.in',
      varianceToleranceBps: 300, // 3.00%
      currentFinancialYear: '2026-27',
      nextInvoiceSeq: 1,
      nextCreditNoteSeq: 1,
    });

    // 2. Demo Users for all 5 Roles
    const pwdHash = hashPassword(DEMO_PASSWORD);
    const insertedUsers: Record<string, number> = {};
    for (const u of DEMO_USERS) {
      const res = await tx
        .insert(users)
        .values({
          uid: u.uid,
          username: u.username,
          email: u.email,
          fullName: u.fullName,
          role: u.role,
          passwordHash: pwdHash,
          phone: u.phone,
          assignedRegion: u.assignedRegion,
          isActive: true,
        })
        .returning();
      insertedUsers[u.username] = res[0].id;
    }

    // 3. Customers (Retailer A in Tamil Nadu -> Salesman A, Distributor B in Karnataka -> Salesman B, plus extra)
    const [retA] = await tx
      .insert(customers)
      .values({
        code: 'CUST-RET-A',
        name: 'Retailer A (Trichy Retail Stores)',
        customerType: 'retailer',
        gstin: '33AABCS1429B1Z2',
        stateName: 'Tamil Nadu',
        stateCode: '33',
        address: '42 Big Bazaar Street, Tiruchirappalli, TN 620008',
        phone: '+91 98422 44010',
        assignedSalesmanId: insertedUsers['salesman_a'],
        creditLimitPaisa: 5000000,
      })
      .returning();

    const [distB] = await tx
      .insert(customers)
      .values({
        code: 'CUST-DIST-B',
        name: 'Distributor B (Deccan Snack Traders)',
        customerType: 'distributor',
        gstin: '29AABCD7812K1Z8',
        stateName: 'Karnataka',
        stateCode: '29',
        address: '18 APMC Yard, Yeshwanthpur, Bengaluru, KA 560022',
        phone: '+91 98450 88220',
        assignedSalesmanId: insertedUsers['salesman_b'],
        creditLimitPaisa: 15000000,
      })
      .returning();

    await tx.insert(customers).values([
      {
        code: 'CUST-RET-C',
        name: 'Anandha Super Market',
        customerType: 'retailer',
        gstin: '33AADCA9011M1Z4',
        stateName: 'Tamil Nadu',
        stateCode: '33',
        address: '105 Salai Road, Woraiyur, Tiruchirappalli, TN 620003',
        phone: '+91 98424 19001',
        assignedSalesmanId: insertedUsers['salesman_a'],
        creditLimitPaisa: 4000000,
      },
      {
        code: 'CUST-DIST-D',
        name: 'Cauvery Wholesale Mart',
        customerType: 'distributor',
        gstin: '29AABCC5541P1Z9',
        stateName: 'Karnataka',
        stateCode: '29',
        address: '92 KR Market Road, Mysuru, KA 570001',
        phone: '+91 98455 77112',
        assignedSalesmanId: insertedUsers['salesman_b'],
        creditLimitPaisa: 12000000,
      },
    ]);

    // 4. Suppliers
    await tx.insert(suppliers).values([
      {
        code: 'SUP-MILL-01',
        name: 'Kongu Agro Flour Mills',
        gstin: '33AAACK9182D1Z3',
        stateName: 'Tamil Nadu',
        stateCode: '33',
        address: 'Perundurai Industrial Park, Erode, TN 638052',
        phone: '+91 94430 22110',
      },
      {
        code: 'SUP-OIL-02',
        name: 'Vellore Cold-Press Oils',
        gstin: '33AABCV4401E1Z7',
        stateName: 'Tamil Nadu',
        stateCode: '33',
        address: 'Katpadi Main Road, Vellore, TN 632007',
        phone: '+91 94432 55009',
      },
      {
        code: 'SUP-PKG-03',
        name: 'Madurai FlexiPack & Cartons',
        gstin: '33AAACM6612R1Z1',
        stateName: 'Tamil Nadu',
        stateCode: '33',
        address: 'Kappalur Industrial Estate, Madurai, TN 625008',
        phone: '+91 94421 77880',
      },
    ]);

    // 5. Recipes (BOM kept separate from pack sizes!)
    const [murukkuRecipe] = await tx
      .insert(recipes)
      .values({
        code: 'BOM-MURUKKU-01',
        name: 'Classic Butter & Rice Murukku Dough',
        productFamily: 'Murukku',
        expectedBatchWeightGrams: 40000, // 40,000 g finished output = 200 pkts of 200g OR 80 pkts of 500g
        notes: 'Standard 40 kg flour batch yields 40,000 g finished murukku (200 x 200 g packets or 80 x 500 g packets).',
      })
      .returning();

    // 6. Items (Raw Materials, Packaging, Finished Goods)
    const [flour] = await tx
      .insert(items)
      .values({
        sku: 'RM-FLOUR',
        name: 'Flour (Rice & Urad Blend)',
        category: 'raw_material',
        baseUnit: 'g',
        displayUnit: 'kg',
        unitScaleToBase: 1000,
        hsnCode: '11029090',
        gstRateBps: 0,
        reorderLevelMilli: displayQtyToMilli('50', 1000), // 50 kg
        standardRatePaisa: 4200, // ₹42.00 / kg
        isBenchmarkItem: true,
      })
      .returning();

    const [oil] = await tx
      .insert(items)
      .values({
        sku: 'RM-OIL',
        name: 'Cooking Oil',
        category: 'raw_material',
        baseUnit: 'ml',
        displayUnit: 'litre',
        unitScaleToBase: 1000,
        hsnCode: '15121910',
        gstRateBps: 500,
        reorderLevelMilli: displayQtyToMilli('15', 1000), // 15 L
        standardRatePaisa: 14000, // ₹140.00 / L
        isBenchmarkItem: true,
      })
      .returning();

    const [spice] = await tx
      .insert(items)
      .values({
        sku: 'RM-SPICE',
        name: 'Salt and Spice Mix',
        category: 'raw_material',
        baseUnit: 'g',
        displayUnit: 'kg',
        unitScaleToBase: 1000,
        hsnCode: '09109990',
        gstRateBps: 500,
        reorderLevelMilli: displayQtyToMilli('2', 1000), // 2 kg
        standardRatePaisa: 20000, // ₹200.00 / kg
        isBenchmarkItem: true,
      })
      .returning();

    const [pouch200] = await tx
      .insert(items)
      .values({
        sku: 'PKG-POUCH-200',
        name: '200 g Pouch',
        category: 'packaging',
        baseUnit: 'piece',
        displayUnit: 'piece',
        unitScaleToBase: 1,
        hsnCode: '39232100',
        gstRateBps: 1800,
        reorderLevelMilli: displayQtyToMilli('250', 1),
        standardRatePaisa: 250, // ₹2.50 / piece
        isBenchmarkItem: true,
      })
      .returning();

    const [carton20] = await tx
      .insert(items)
      .values({
        sku: 'PKG-CARTON-20',
        name: 'Carton (20 Packets)',
        category: 'packaging',
        baseUnit: 'piece',
        displayUnit: 'piece',
        unitScaleToBase: 1,
        hsnCode: '48191010',
        gstRateBps: 1200,
        reorderLevelMilli: displayQtyToMilli('15', 1),
        standardRatePaisa: 1500, // ₹15.00 / piece
        isBenchmarkItem: true,
      })
      .returning();

    // Documented opening FG cost: ₹28.85/pkt = (3320 + 500 + 150 + 1800)/200 = ₹28.85
    const [murukku200] = await tx
      .insert(items)
      .values({
        sku: 'FG-MUR-200G',
        name: 'Murukku 200 g',
        category: 'finished_good',
        productCategory: 'Traditional Snacks',
        baseUnit: 'piece',
        displayUnit: 'packet',
        unitScaleToBase: 1,
        hsnCode: '21069099',
        gstRateBps: 500, // 5% GST
        reorderLevelMilli: displayQtyToMilli('60', 1),
        standardRatePaisa: 5000, // ₹50.00 selling price before tax
        packWeightGrams: 200,
        packetsPerCarton: 20,
        recipeId: murukkuRecipe.id,
        pouchItemId: pouch200.id,
        cartonItemId: carton20.id,
        openingCostPaisa: 2885, // ₹28.85 documented opening standard cost per packet
        isBenchmarkItem: true,
      })
      .returning();

    // Optional Demo Catalog Recipes & Products
    const [mixtureRecipe] = await tx
      .insert(recipes)
      .values({
        code: 'BOM-MIXTURE-01',
        name: 'Madras Spice Mixture Blend',
        productFamily: 'Mixture',
        expectedBatchWeightGrams: 30000,
        notes: 'Optional demo BOM for Mixture 200 g (150 packets per 30 kg batch).',
      })
      .returning();

    const [bananaRecipe] = await tx
      .insert(recipes)
      .values({
        code: 'BOM-BANANA-01',
        name: 'Nendran Banana Chips Batch',
        productFamily: 'Chips',
        expectedBatchWeightGrams: 20000,
        notes: 'Optional demo BOM for Banana Chips 200 g (100 packets per 20 kg batch).',
      })
      .returning();

    const [mixture200] = await tx
      .insert(items)
      .values({
        sku: 'FG-MIX-200G',
        name: 'Mixture 200 g',
        category: 'finished_good',
        productCategory: 'Namkeen & Mixtures',
        baseUnit: 'piece',
        displayUnit: 'packet',
        unitScaleToBase: 1,
        hsnCode: '21069099',
        gstRateBps: 500,
        reorderLevelMilli: 0,
        standardRatePaisa: 5500,
        packWeightGrams: 200,
        packetsPerCarton: 20,
        recipeId: mixtureRecipe.id,
        pouchItemId: pouch200.id,
        cartonItemId: carton20.id,
        openingCostPaisa: 0,
        isBenchmarkItem: false,
      })
      .returning();

    const [banana200] = await tx
      .insert(items)
      .values({
        sku: 'FG-BAN-200G',
        name: 'Banana Chips 200 g',
        category: 'finished_good',
        productCategory: 'Chips & Crisps',
        baseUnit: 'piece',
        displayUnit: 'packet',
        unitScaleToBase: 1,
        hsnCode: '20081940',
        gstRateBps: 1200,
        reorderLevelMilli: 0,
        standardRatePaisa: 6000,
        packWeightGrams: 200,
        packetsPerCarton: 20,
        recipeId: bananaRecipe.id,
        pouchItemId: pouch200.id,
        cartonItemId: carton20.id,
        openingCostPaisa: 0,
        isBenchmarkItem: false,
      })
      .returning();

    // 7. Recipe Ingredients
    await tx.insert(recipeIngredients).values([
      {
        recipeId: murukkuRecipe.id,
        itemId: flour.id,
        qtyMilliPerBatch: displayQtyToMilli('40', 1000),
        unitLabel: 'kg',
        notes: 'Primary flour base',
      },
      {
        recipeId: murukkuRecipe.id,
        itemId: oil.id,
        qtyMilliPerBatch: displayQtyToMilli('10', 1000),
        unitLabel: 'litre',
        notes: 'Frying & dough shortening',
      },
      {
        recipeId: murukkuRecipe.id,
        itemId: spice.id,
        qtyMilliPerBatch: displayQtyToMilli('1.2', 1000),
        unitLabel: 'kg',
        notes: 'Salt, sesame, asafoetida & cumin blend',
      },
      {
        recipeId: mixtureRecipe.id,
        itemId: flour.id,
        qtyMilliPerBatch: displayQtyToMilli('24', 1000),
        unitLabel: 'kg',
        notes: 'Sev & boondi gram flour blend',
      },
      {
        recipeId: mixtureRecipe.id,
        itemId: oil.id,
        qtyMilliPerBatch: displayQtyToMilli('7', 1000),
        unitLabel: 'litre',
        notes: 'Frying oil',
      },
      {
        recipeId: mixtureRecipe.id,
        itemId: spice.id,
        qtyMilliPerBatch: displayQtyToMilli('1.5', 1000),
        unitLabel: 'kg',
        notes: 'Curry leaf, chili & salt seasoning',
      },
      {
        recipeId: bananaRecipe.id,
        itemId: oil.id,
        qtyMilliPerBatch: displayQtyToMilli('6', 1000),
        unitLabel: 'litre',
        notes: 'Deep-frying oil',
      },
      {
        recipeId: bananaRecipe.id,
        itemId: spice.id,
        qtyMilliPerBatch: displayQtyToMilli('0.6', 1000),
        unitLabel: 'kg',
        notes: 'Turmeric & pepper-salt sprinkle',
      },
    ]);

    // 8. Price Lists
    const [defaultPriceList] = await tx
      .insert(priceLists)
      .values({
        name: 'Standard Factory Wholesale & Retail List (FY 2026-27)',
        customerType: 'all',
        isDefault: true,
        isActive: true,
      })
      .returning();

    await tx.insert(priceListItems).values([
      {
        priceListId: defaultPriceList.id,
        itemId: murukku200.id,
        customerId: null,
        pricePaisaPerPacket: 5000,
        minQtyPackets: 1,
      },
      {
        priceListId: defaultPriceList.id,
        itemId: murukku200.id,
        customerId: retA.id,
        pricePaisaPerPacket: 5000,
        minQtyPackets: 1,
      },
      {
        priceListId: defaultPriceList.id,
        itemId: murukku200.id,
        customerId: distB.id,
        pricePaisaPerPacket: 5000,
        minQtyPackets: 1,
      },
      {
        priceListId: defaultPriceList.id,
        itemId: mixture200.id,
        customerId: null,
        pricePaisaPerPacket: 5500,
        minQtyPackets: 1,
      },
      {
        priceListId: defaultPriceList.id,
        itemId: banana200.id,
        customerId: null,
        pricePaisaPerPacket: 6000,
        minQtyPackets: 1,
      },
    ]);

    // 9. Opening Stock Ledger (Section 5 exact balances)
    const adminId = insertedUsers['admin'];
    const openingEntries = [
      {
        itemId: flour.id,
        qtyMilli: displayQtyToMilli('100', 1000),
        unitCost: 4200,
        totalVal: 420000,
        batchNo: 'OPN-FLR-01',
        expiryDate: '2027-05-31',
        notes: 'Opening stock: 100 kg flour @ ₹42/kg',
      },
      {
        itemId: oil.id,
        qtyMilli: displayQtyToMilli('30', 1000),
        unitCost: 14000,
        totalVal: 420000,
        batchNo: 'OPN-OIL-01',
        expiryDate: '2027-08-31',
        notes: 'Opening stock: 30 L cooking oil @ ₹140/L',
      },
      {
        itemId: spice.id,
        qtyMilli: displayQtyToMilli('5', 1000),
        unitCost: 20000,
        totalVal: 100000,
        batchNo: 'OPN-SPC-01',
        expiryDate: '2027-06-30',
        notes: 'Opening stock: 5 kg spice mix @ ₹200/kg',
      },
      {
        itemId: pouch200.id,
        qtyMilli: displayQtyToMilli('500', 1),
        unitCost: 250,
        totalVal: 125000,
        batchNo: 'OPN-PCH-01',
        expiryDate: '',
        notes: 'Opening stock: 500 x 200 g pouches @ ₹2.50/pc',
      },
      {
        itemId: carton20.id,
        qtyMilli: displayQtyToMilli('30', 1),
        unitCost: 1500,
        totalVal: 45000,
        batchNo: 'OPN-CTN-01',
        expiryDate: '',
        notes: 'Opening stock: 30 cartons @ ₹15/pc',
      },
      {
        itemId: murukku200.id,
        qtyMilli: displayQtyToMilli('50', 1),
        unitCost: 2885,
        totalVal: 144250,
        batchNo: 'OPN-FG-01',
        expiryDate: '2027-02-28',
        notes: 'Opening stock: 50 packets Murukku 200 g (valued at standard cost ₹28.85/pkt)',
      },
    ];

    for (const oe of openingEntries) {
      await tx.insert(stockLedger).values({
        itemId: oe.itemId,
        movementType: 'opening',
        qtyDeltaMilli: oe.qtyMilli,
        unitCostPaisaPerDisplay: oe.unitCost,
        valueDeltaPaisa: oe.totalVal,
        sourceType: 'seed',
        sourceId: 0,
        sourceRef: 'OPENING-2026-27',
        batchNo: oe.batchNo,
        expiryDate: oe.expiryDate,
        notes: oe.notes,
        createdById: adminId,
      });
    }

    await tx.insert(auditLogs).values({
      entityType: 'system',
      entityId: 1,
      entityRef: 'OPENING-2026-27',
      action: 'benchmark_master_seeded',
      actorId: adminId,
      actorName: 'Admin',
      actorRole: 'admin',
      note: 'Seeded Section 5 benchmark master data, 6 demo users across 5 roles, and opening stock ledger.',
    });

    return { seeded: true, message: 'Benchmark master data and opening stock seeded.' };
  });
}

// Allow running directly via `npx tsx src/db/seed.ts`
const isDirectRun = process.argv[1] && process.argv[1].endsWith('seed.ts');
if (isDirectRun) {
  const reset = process.argv.includes('--reset');
  ensureSeeded(reset)
    .then((res) => {
      console.log('Seed result:', res);
      process.exit(0);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
