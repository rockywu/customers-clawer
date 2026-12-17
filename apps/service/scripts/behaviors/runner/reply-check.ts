export function checkReply(text: unknown, forbidden: string) {
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    Array.from(text.trim()).length > 100 ||
    /[\u0000-\u001f]|https?:\/\/|\d{7,}|包教包会|保证收益|保证赚钱|<think>|^`{3}/iu.test(text) ||
    forbidden
      .toLowerCase()
      .split(/[,，、\n]/)
      .some((word) => word.trim() && text.toLowerCase().includes(word.trim()))
  )
    throw Error('REPLY_BLOCKED');
  return text.trim();
}
