// Written by scripts/radar/next-role-fit.ts. Do not edit by hand.
import type { NextRoleParams } from "./next-roles";

export const NEXT_ROLE_PARAMS: NextRoleParams = {
  version: "next-roles-2026-12-22",
  intercept: -1.5079,
  // base, open, recent, pace, size, family, sector
  weights: [0.8767, 0.5588, 0.1588, 0.8628, -0.1978, 0.9228, 0.5634],
  // Share of companies that posted the role in a 30-day period.
  base: {
    "Chief of staff": 0.0139,
    "Executive assistant / office": 0.0251,
    "Recruiting / people": 0.0825,
    "Solutions / forward-deployed": 0.1016,
    "SDR / BDR": 0.0601,
    "Customer success / support": 0.0889,
    "Sales leader": 0.0219,
    "Account executive / sales": 0.1192,
    "Partnerships": 0.0665,
    "Marketing": 0.1622,
    "Finance": 0.0729,
    "Legal / compliance": 0.0506,
    "Product designer": 0.0458,
    "Product manager": 0.0681,
    "Engineering manager": 0.0346,
    "Hardware / manufacturing": 0.0298,
    "ML / research": 0.0713,
    "Data / analytics": 0.0426,
    "Security": 0.0442,
    "Software engineer": 0.2037,
    "Operations": 0.0857,
  },
  sectorLift: {
    ai_dev: { "Chief of staff": 0.3151, "Executive assistant / office": 0.1446, "Recruiting / people": -0.0522, "Solutions / forward-deployed": 0.0795, "SDR / BDR": 0.0268, "Customer success / support": -0.0074, "Sales leader": 0.2353, "Account executive / sales": 0.1456, "Partnerships": -0.1346, "Marketing": 0.0584, "Finance": -0.3649, "Legal / compliance": 0.1156, "Product designer": -0.0577, "Product manager": -0.0318, "Engineering manager": 0.0896, "Hardware / manufacturing": -0.5141, "ML / research": 0.2172, "Data / analytics": -0.0535, "Security": 0.0216, "Software engineer": -0.0347, "Operations": -0.4222 },
    fintech: { "Chief of staff": -0.4613, "Executive assistant / office": -0.0608, "Recruiting / people": 0.377, "Solutions / forward-deployed": 0.0513, "SDR / BDR": -0.0013, "Customer success / support": 0.26, "Sales leader": -1.7579, "Account executive / sales": -0.2556, "Partnerships": 0.7033, "Marketing": 0.0473, "Finance": 1.0452, "Legal / compliance": 0.4936, "Product designer": 0.102, "Product manager": 0.0302, "Engineering manager": -0.5556, "Hardware / manufacturing": -1.7579, "ML / research": -0.4191, "Data / analytics": 0.0647, "Security": -0.0786, "Software engineer": -0.4911, "Operations": 0.4474 },
    health_bio: { "Chief of staff": -1.3507, "Executive assistant / office": -0.44, "Recruiting / people": 0.1752, "Solutions / forward-deployed": -0.451, "SDR / BDR": -0.261, "Customer success / support": -0.0462, "Sales leader": -0.2469, "Account executive / sales": -0.4304, "Partnerships": 0.283, "Marketing": 0.1139, "Finance": -0.7543, "Legal / compliance": -0.3975, "Product designer": -0.3183, "Product manager": 0.4374, "Engineering manager": 0.2343, "Hardware / manufacturing": -0.8398, "ML / research": -0.0119, "Data / analytics": -0.2274, "Security": 0.151, "Software engineer": 0.0292, "Operations": 0.7905 },
    other: { "Chief of staff": -1.0258, "Executive assistant / office": -0.3845, "Recruiting / people": -0.2184, "Solutions / forward-deployed": -0.1226, "SDR / BDR": 0.01, "Customer success / support": -0.1402, "Sales leader": -0.2362, "Account executive / sales": -0.1765, "Partnerships": -0.4511, "Marketing": -0.2636, "Finance": -0.0227, "Legal / compliance": -0.8902, "Product designer": 0.1747, "Product manager": -0.1541, "Engineering manager": -0.1524, "Hardware / manufacturing": 1.0217, "ML / research": -0.6171, "Data / analytics": 0.1536, "Security": -0.0937, "Software engineer": 0.2706, "Operations": 0.1532 },
  },
};
