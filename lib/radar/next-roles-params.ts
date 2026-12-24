// Written by scripts/radar/next-role-fit.ts. Do not edit by hand.
import type { NextRoleParams } from "./next-roles";

export const NEXT_ROLE_PARAMS: NextRoleParams = {
  version: "next-roles-2026-12-23",
  intercept: -1.5718,
  // base, open, recent, pace, size, family, sector
  weights: [0.7966, 0.5126, 0.2413, 0.926, -0.2496, 0.8006, 0.5672],
  // Share of companies that posted the role in a 30-day period.
  base: {
    "Operations": 0.1043,
    "People and recruiting": 0.0867,
    "Customer and solutions": 0.1508,
    "Sales": 0.2075,
    "Marketing": 0.1536,
    "Finance and legal": 0.0951,
    "Product and design": 0.109,
    "Software engineering": 0.2317,
    "Hardware and manufacturing": 0.043,
    "AI, research and data": 0.0969,
  },
  sectorLift: {
    ai_dev: { "Operations": -0.251, "People and recruiting": 0.0013, "Customer and solutions": 0.0577, "Sales": 0.0616, "Marketing": 0.0355, "Finance and legal": -0.1189, "Product and design": -0.0402, "Software engineering": 0.0052, "Hardware and manufacturing": -0.5094, "AI, research and data": 0.1175 },
    fintech: { "Operations": 0.3206, "People and recruiting": 0.3083, "Customer and solutions": 0.0752, "Sales": 0.06, "Marketing": 0.125, "Finance and legal": 0.7961, "Product and design": 0.0638, "Software engineering": -0.3091, "Hardware and manufacturing": -2.0202, "AI, research and data": -0.2542 },
    health_bio: { "Operations": 0.702, "People and recruiting": 0.1788, "Customer and solutions": -0.0802, "Sales": -0.1508, "Marketing": 0.0592, "Finance and legal": -0.4209, "Product and design": 0.2394, "Software engineering": -0.1398, "Hardware and manufacturing": -0.3697, "AI, research and data": 0.0631 },
    other: { "Operations": -0.0003, "People and recruiting": -0.3207, "Customer and solutions": -0.1926, "Sales": -0.1624, "Marketing": -0.219, "Finance and legal": -0.1399, "Product and design": -0.0408, "Software engineering": 0.1622, "Hardware and manufacturing": 0.9968, "AI, research and data": -0.325 },
  },
};
