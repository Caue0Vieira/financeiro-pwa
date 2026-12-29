/**
 * Asks for a new webhook URL. The answer can be lost after the server already replaced the token,
 * so a failure returns nothing: whoever kept the old URL must forget it and ask the server again.
 * Reloading the screen's status never turns a success into a failure.
 */
export async function regenerateUrl(create: () => Promise<string>, reload: () => Promise<void>) {
  const url = await create().catch(() => undefined);
  await reload().catch(() => undefined);
  return url;
}
