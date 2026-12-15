// Exact titles only: ordinary login instructions and prose must not trigger risk.
// Page callers must additionally restrict matches to headings or dialog content.
export const deviceVerificationTitle =
  /^\s*(?:请完成)?(?:设备(?:安全)?验证|扫码验证)\s*[。！!：:]?\s*$/;

// This observed challenge title is distinct from ordinary SMS login instructions.
// Page callers also require a visible input and action in the same compact overlay.
export const smsVerificationTitle = /^\s*接收短信验证码\s*[。！!：:]?\s*$/;
export const smsVerificationAction = /^\s*(?:获取验证码|验证)\s*$/;

export function isVerificationDialog(message: string): boolean {
  return (
    /安全验证|滑块验证|验证码|访问异常|操作频繁|风险验证/.test(message) ||
    message.split(/\r?\n/).some((line) => deviceVerificationTitle.test(line))
  );
}
