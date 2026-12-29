import { v } from "convex/values";
import { userMutation, userQuery } from "./functions";
import { money } from "./ledgerSchema";
import { createGoal, listGoals, setGoalAllocation } from "./model/goals";

export const create = userMutation({
  args: {
    submissionId: v.string(),
    name: v.string(),
    icon: v.string(),
    target: money,
    dueOn: v.optional(v.union(v.string(), v.null())),
  },
  handler: createGoal,
});

export const setAllocation = userMutation({
  args: {
    goalId: v.id("savingsGoals"),
    expectedVersion: v.number(),
    accountId: v.id("accounts"),
    money,
  },
  handler: setGoalAllocation,
});

export const list = userQuery({
  args: { today: v.string() },
  handler: listGoals,
});
