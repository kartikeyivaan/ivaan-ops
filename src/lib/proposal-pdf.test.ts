import { describe, expect, it } from "vitest";
import {
  buildProposalBom,
  calculateProposedSystemKwp,
  calculateStructureCapacity,
  calculateTotalSystemKw,
  formatQuoteCardPanelLine,
  resolveInverterKw,
  totalProposedPanelCount,
} from "@/lib/proposal-bom";
import {
  calculateEnvironmentalImpact,
  calculateGenerationEstimate,
  calculateMonthlyGeneration,
  SPECIFIC_GENERATION_KWH_PER_KWP,
} from "@/lib/proposal-generation";
import { formatProposalDocumentNumber, formatRevisionProposalLabel } from "@/lib/project-proposals";

describe("proposal generation", () => {
  it("calculates annual generation at 1550 kWh/kWp", () => {
    const result = calculateGenerationEstimate(3.3);
    expect(result.annualGenerationKwh).toBe(Math.round(3.3 * SPECIFIC_GENERATION_KWH_PER_KWP));
    expect(result.specificGenerationKwhPerKwp).toBe(1550);
  });

  it("derives environmental impact from annual generation", () => {
    const generation = calculateGenerationEstimate(4);
    const impact = calculateEnvironmentalImpact(generation.annualGenerationKwh);
    expect(impact.co2OffsetMetricTons).toBeGreaterThan(0);
    expect(impact.equivalentTreesPlanted).toBeGreaterThan(0);
  });

  it("varies monthly generation by Jalgaon seasonal solar factors", () => {
    const annual = calculateGenerationEstimate(3.3).annualGenerationKwh;
    const rows = calculateMonthlyGeneration(annual);
    const values = rows.map((row) => row.acEnergyKwh);

    expect(rows).toHaveLength(12);
    expect(new Set(values).size).toBeGreaterThan(1);
    expect(rows[3]?.month).toBe("April");
    expect(rows[3]!.acEnergyKwh).toBeGreaterThan(rows[6]!.acEnergyKwh);
    expect(rows.reduce((sum, row) => sum + row.acEnergyKwh, 0)).toBe(annual);
  });
});

describe("proposal bom", () => {
  it("resolves inverter capacity from upgrade, package default, then panel fallback", () => {
    expect(resolveInverterKw(null)).toBe(3);
    expect(resolveInverterKw(undefined)).toBe(3);
    expect(resolveInverterKw(0)).toBe(3);
    expect(resolveInverterKw(null, 6)).toBe(3);
    expect(resolveInverterKw(undefined, 9)).toBe(5);
    expect(resolveInverterKw(0, 9)).toBe(5);
    expect(resolveInverterKw(null, 6, 5)).toBe(5);
    expect(resolveInverterKw(null, 6, 3.3)).toBe(3.3);
    expect(resolveInverterKw(0, 9, 5)).toBe(5);
    expect(resolveInverterKw(4, 6, 3.3)).toBe(4);
    expect(resolveInverterKw(5, 6)).toBe(5);
    expect(resolveInverterKw(6, 9)).toBe(6);
  });

  it("uses package default inverter on DCR BOM when module alternate is selected", () => {
    const bom = buildProposalBom({
      panelWp: 610,
      panelCount: 8,
      systemKw: 4.9,
      dcrAdditionalPanels: 0,
      ndcrAdditionalPanels: 0,
      ndcrPanelWp: 580,
      inverterBrand: "Polycab",
      inverterKw: 5,
      connectionPhase: "SINGLE_PHASE",
      structureType: "CUSTOM_FABRICATED",
      ndcrComplete: false,
      moduleDisplayName: "Waaree - TOPCon DCR - 610 Wp",
      moduleMake: "Waaree",
    });

    const inverter = bom.find((line) => line.item === "Solar Inverter");
    expect(inverter?.capacity).toBe("5 kW (Single Phase)");
    expect(bom[0]?.description).toContain("610");
  });

  it("adds + to the wattage of a selected module in description and capacity", () => {
    const bom = buildProposalBom({
      panelWp: 570,
      panelCount: 6,
      systemKw: 3.4,
      dcrAdditionalPanels: 0,
      ndcrAdditionalPanels: 0,
      ndcrPanelWp: 580,
      inverterBrand: "Polycab",
      inverterKw: 3,
      connectionPhase: "SINGLE_PHASE",
      structureType: "CUSTOM_FABRICATED",
      moduleDisplayName: "Modules - Waaree - TOPCon DCR - 570 Wp",
      moduleMake: "Waaree",
    });

    expect(bom[0]?.description).toBe("Modules - Waaree - TOPCon DCR - 570+ Wp Modules");
    expect(bom[0]?.capacity).toBe("570+Wp");
  });

  it("includes separate DCR and NDCR module rows", () => {
    const bom = buildProposalBom({
      panelWp: 570,
      panelCount: 6,
      systemKw: 3.3,
      dcrAdditionalPanels: 0,
      ndcrAdditionalPanels: 1,
      ndcrPanelWp: 580,
      inverterBrand: "Polycab",
      inverterKw: 3,
      connectionPhase: "SINGLE_PHASE",
      structureType: "CUSTOM_FABRICATED",
    });

    const moduleLines = bom.filter((line) => line.description.includes("Modules"));
    expect(moduleLines).toHaveLength(2);
    expect(moduleLines[0]?.description).toBe(
      "Waaree TOPCON DCR Bi-570+Wp Modules",
    );
    expect(moduleLines[1]?.description).toContain("NDCR Bi-580+Wp");
  });

  it("uses selected NDCR module qty for complete NDCR packages", () => {
    const bom = buildProposalBom({
      panelWp: 580,
      panelCount: 18,
      systemKw: 10.44,
      dcrAdditionalPanels: 0,
      ndcrAdditionalPanels: 0,
      ndcrPanelWp: 580,
      inverterBrand: "Polycab",
      inverterKw: 10,
      connectionPhase: "SINGLE_PHASE",
      structureType: "CUSTOM_FABRICATED",
      ndcrComplete: true,
    });

    expect(bom[0]?.description).toBe("Waaree NDCR Bi-580+Wp Modules");
    expect(bom[0]?.qty).toBe("18");
  });

  it("uses the selected module product name in NDCR BOM description", () => {
    const bom = buildProposalBom({
      panelWp: 585,
      panelCount: 18,
      systemKw: 10.53,
      dcrAdditionalPanels: 0,
      ndcrAdditionalPanels: 0,
      ndcrPanelWp: 585,
      inverterBrand: "Polycab",
      inverterKw: 10,
      connectionPhase: "SINGLE_PHASE",
      structureType: "CUSTOM_FABRICATED",
      ndcrComplete: true,
      moduleDisplayName: "Waaree 585Wp TOPCon NDCR Bifacial",
      moduleMake: "Waaree",
    });

    expect(bom[0]?.description).toBe("Waaree 585+Wp TOPCon NDCR Bifacial Modules");
    expect(bom[0]?.capacity).toBe("585+Wp");
    expect(bom[0]?.qty).toBe("18");
    expect(bom[0]?.make).toBe("Waaree");
  });

  it("uses Mono-PERC for 530+Wp and TOPCON for 570+Wp DCR modules", () => {
    expect(
      buildProposalBom({
        panelWp: 530,
        panelCount: 6,
        systemKw: 3.3,
        dcrAdditionalPanels: 0,
        ndcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        inverterBrand: "Polycab",
        inverterKw: 3,
        connectionPhase: "SINGLE_PHASE",
        structureType: "CUSTOM_FABRICATED",
      })[0]?.description,
    ).toBe("Waaree Mono-PERC DCR Bi-530+Wp Modules");

    expect(
      buildProposalBom({
        panelWp: 570,
        panelCount: 6,
        systemKw: 3.3,
        dcrAdditionalPanels: 0,
        ndcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        inverterBrand: "Polycab",
        inverterKw: 3,
        connectionPhase: "SINGLE_PHASE",
        structureType: "CUSTOM_FABRICATED",
      })[0]?.description,
    ).toBe("Waaree TOPCON DCR Bi-570+Wp Modules");
  });

  it("calculates proposed system kWp from all panel wattages", () => {
    expect(
      calculateProposedSystemKwp({
        panelWp: 570,
        panelCount: 9,
        dcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        ndcrAdditionalPanels: 1,
        futureStructurePanels: 0,
      }),
    ).toBe(5.7);
    expect(
      totalProposedPanelCount({
        panelCount: 9,
        dcrAdditionalPanels: 0,
        ndcrAdditionalPanels: 1,
        futureStructurePanels: 2,
      }),
    ).toBe(12);
  });

  it("calculates total system kW without future structure panels", () => {
    expect(
      calculateTotalSystemKw({
        panelWp: 530,
        panelCount: 6,
        dcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        ndcrAdditionalPanels: 0,
      }),
    ).toBe(3.18);
    expect(
      calculateTotalSystemKw({
        panelWp: 570,
        panelCount: 9,
        dcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        ndcrAdditionalPanels: 0,
      }),
    ).toBe(5.13);
    expect(
      calculateTotalSystemKw({
        panelWp: 570,
        panelCount: 6,
        dcrAdditionalPanels: 2,
        ndcrPanelWp: 580,
        ndcrAdditionalPanels: 1,
      }),
    ).toBe(5.14);
  });

  it("calculates structure capacity from base panels and future provision", () => {
    expect(calculateStructureCapacity(6, 0)).toBe(6);
    expect(calculateStructureCapacity(9, 3)).toBe(12);
  });

  it("formats quote-card panel lines for DCR and NDCR complete systems", () => {
    expect(
      formatQuoteCardPanelLine({
        ndcrComplete: false,
        panelWp: 570,
        panelCount: 6,
        dcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        ndcrAdditionalPanels: 2,
      }),
    ).toBe("DCR: Waaree 570+Wp × 6 | NDCR: Waaree 580+Wp × 2");

    expect(
      formatQuoteCardPanelLine({
        ndcrComplete: true,
        panelWp: 580,
        panelCount: 18,
        dcrAdditionalPanels: 0,
        ndcrPanelWp: 580,
        ndcrAdditionalPanels: 0,
        moduleDisplayName: "Waaree 580Wp NDCR",
      }),
    ).toBe("NDCR: Waaree 580+Wp NDCR × 18");
  });
});

describe("proposal document numbers", () => {
  it("formats revision labels and document numbers", () => {
    expect(formatRevisionProposalLabel(0)).toBe("R0");
    expect(formatRevisionProposalLabel(2)).toBe("R2");
    expect(formatProposalDocumentNumber("ISE-PP-2526-00001", 0)).toBe("ISE-PP-2526-00001");
    expect(formatProposalDocumentNumber("ISE-PP-2526-00001", 2)).toBe("ISE-PP-2526-00001-R2");
  });
});
