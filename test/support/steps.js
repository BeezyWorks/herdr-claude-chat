// Small things several tests do.
export const MINUTE = 60000;
export const states = (window) => window.mine().map((m) => m.state);
export const isSend = (call) => call.kind === "hc" && call.command === "send";
export const failingOnce = (isMatch, trouble) => {
  let isDone = false;
  return (call) => { if (isDone || !isMatch(call)) return null; isDone = true; return trouble; };
};
export const opened = async (fleet, options, windowOptions) => {
  const session = fleet.session(options);
  const window = await fleet.window(session, windowOptions);
  await fleet.pass(2000);
  return { session, window };
};
