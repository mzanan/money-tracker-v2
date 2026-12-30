/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as crons from "../crons.js";
import type * as debts from "../debts.js";
import type * as functions from "../functions.js";
import type * as goals from "../goals.js";
import type * as ledger from "../ledger.js";
import type * as ledgerSchema from "../ledgerSchema.js";
import type * as model_accounts from "../model/accounts.js";
import type * as model_amounts from "../model/amounts.js";
import type * as model_balancesThroughDay from "../model/balancesThroughDay.js";
import type * as model_currentBalances from "../model/currentBalances.js";
import type * as model_debts from "../model/debts.js";
import type * as model_goals from "../model/goals.js";
import type * as model_ledgerRead from "../model/ledgerRead.js";
import type * as model_ledgerWrite from "../model/ledgerWrite.js";
import type * as model_operations from "../model/operations.js";
import type * as model_ownership from "../model/ownership.js";
import type * as model_paymentLinks from "../model/paymentLinks.js";
import type * as model_preferences from "../model/preferences.js";
import type * as model_projection from "../model/projection.js";
import type * as model_rates from "../model/rates.js";
import type * as model_reconcile from "../model/reconcile.js";
import type * as model_reminders from "../model/reminders.js";
import type * as model_rowRules from "../model/rowRules.js";
import type * as model_scopedDb from "../model/scopedDb.js";
import type * as model_stays from "../model/stays.js";
import type * as model_transferPairs from "../model/transferPairs.js";
import type * as model_users from "../model/users.js";
import type * as model_versions from "../model/versions.js";
import type * as preferenceFields from "../preferenceFields.js";
import type * as preferences from "../preferences.js";
import type * as reminderSchema from "../reminderSchema.js";
import type * as reminders from "../reminders.js";
import type * as stays from "../stays.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  crons: typeof crons;
  debts: typeof debts;
  functions: typeof functions;
  goals: typeof goals;
  ledger: typeof ledger;
  ledgerSchema: typeof ledgerSchema;
  "model/accounts": typeof model_accounts;
  "model/amounts": typeof model_amounts;
  "model/balancesThroughDay": typeof model_balancesThroughDay;
  "model/currentBalances": typeof model_currentBalances;
  "model/debts": typeof model_debts;
  "model/goals": typeof model_goals;
  "model/ledgerRead": typeof model_ledgerRead;
  "model/ledgerWrite": typeof model_ledgerWrite;
  "model/operations": typeof model_operations;
  "model/ownership": typeof model_ownership;
  "model/paymentLinks": typeof model_paymentLinks;
  "model/preferences": typeof model_preferences;
  "model/projection": typeof model_projection;
  "model/rates": typeof model_rates;
  "model/reconcile": typeof model_reconcile;
  "model/reminders": typeof model_reminders;
  "model/rowRules": typeof model_rowRules;
  "model/scopedDb": typeof model_scopedDb;
  "model/stays": typeof model_stays;
  "model/transferPairs": typeof model_transferPairs;
  "model/users": typeof model_users;
  "model/versions": typeof model_versions;
  preferenceFields: typeof preferenceFields;
  preferences: typeof preferences;
  reminderSchema: typeof reminderSchema;
  reminders: typeof reminders;
  stays: typeof stays;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
