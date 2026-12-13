import { Plan } from "../domain/models/plan.js";

const plans: Readonly<Record<string, Plan>> = {
  basic: new Plan("basic", 999, 7),
  pro: new Plan("pro", 1999, 0),
};

export function findPlan(planId: string): Plan | undefined {
  return plans[planId];
}
