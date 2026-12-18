import { signInMutation, userQuery, viewerQuery } from "./functions";
import { toOwnUser } from "./model/users";

export const signIn = signInMutation({
  args: {},
  handler: async (ctx) => toOwnUser(ctx.user),
});

export const me = userQuery({
  args: {},
  handler: async (ctx) => toOwnUser(ctx.user),
});

export const viewerId = viewerQuery({
  args: {},
  handler: async (ctx) => ctx.user._id,
});
