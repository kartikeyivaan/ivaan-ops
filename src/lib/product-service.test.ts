import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { listProducts } from "@/lib/product-service";

function fakePrisma(productCount: number) {
  const products = Array.from({ length: productCount }, (_, index) => ({
    id: `product-${index}`,
    category: { id: "c", name: "Panel", createdAt: new Date(), updatedAt: new Date() },
    brand: { id: "b", name: "Brand", createdAt: new Date(), updatedAt: new Date() },
    technology: null,
    prices: [],
    kitComponents: [],
    serialTracking: true,
    capacity: 1,
    gstRate: 12,
    createdAt: new Date(),
    updatedAt: new Date(),
  }));
  const stockQuery = vi.fn().mockResolvedValue([]);
  const prisma = {
    product: { findMany: vi.fn().mockResolvedValue(products) },
    warehouse: { findMany: stockQuery },
  } as unknown as PrismaClient;
  return { prisma, stockQuery };
}

describe("listProducts stock count", () => {
  it("runs no stock queries when stock is not wanted", async () => {
    const { prisma, stockQuery } = fakePrisma(100);

    const result = await listProducts(prisma, "company", {}, { includeStock: false });

    expect(result).toHaveLength(100);
    expect(stockQuery).not.toHaveBeenCalled();
  });

  it("still counts stock by default", async () => {
    const { prisma, stockQuery } = fakePrisma(100);

    await listProducts(prisma, "company", {});

    expect(stockQuery).toHaveBeenCalledTimes(100);
  });
});
