import type { CDPSession } from 'playwright';
import {
  deviceVerificationTitle,
  smsVerificationAction,
  smsVerificationTitle,
} from './verification-text.js';

export const captureVerificationSnapshot = (session: CDPSession) =>
  session.send('DOMSnapshot.captureSnapshot', {
    computedStyles: ['display', 'visibility', 'opacity', 'position'],
  });

export type VerificationSnapshot = Awaited<ReturnType<typeof captureVerificationSnapshot>>;

/** Pure snapshot interpretation; never returns page text, input values or URLs. */
export function inspectVerificationSnapshot(snapshot: VerificationSnapshot) {
  if (
    snapshot.documents.length === 0 ||
    snapshot.documents.length > 32 ||
    snapshot.documents.reduce((sum, doc) => sum + (doc.nodes.nodeType?.length ?? 100001), 0) >
      100000
  )
    throw new Error('PLATFORM_RISK_OBSERVATION_TIMEOUT');
  const summary = {
    documents: snapshot.documents.length,
    closed_roots: 0,
    titles: 0,
    device_text: 0,
    security_text: 0,
    scan_text: 0,
    verify_text: 0,
    scan_overlay: 0,
    closed_scan_overlay: 0,
    sms_overlay: 0,
    closed_sms_overlay: 0,
  };
  const hosts = new Map<number, { document: number; node: number }>();
  // Compute inherited visibility/exclusions once, including text nodes whose
  // snapshot computed-style arrays are empty. Never compose hidden prose.
  const documents = snapshot.documents.map((doc, document) => {
    const { nodes, layout } = doc;
    if (
      !nodes.nodeType ||
      nodes.nodeType.length === 0 ||
      !nodes.parentIndex ||
      !nodes.nodeName ||
      !nodes.nodeValue ||
      !nodes.attributes
    )
      throw new Error('PLATFORM_RISK_OBSERVATION_TIMEOUT');
    const layouts = new Map(layout.nodeIndex.map((node, index) => [node, index]));
    const closed = new Set<number>();
    nodes.shadowRootType?.index.forEach((index, offset) => {
      if (snapshot.strings[nodes.shadowRootType!.value[offset]!] === 'closed') {
        closed.add(index);
        summary.closed_roots++;
      }
    });
    nodes.contentDocumentIndex?.index.forEach((node, offset) => {
      hosts.set(nodes.contentDocumentIndex!.value[offset]!, { document, node });
    });
    const hidden: boolean[] = [];
    const excluded: boolean[] = [];
    const inClosed: boolean[] = [];
    const visible: boolean[] = [];
    const texts: string[] = [];
    const media: boolean[] = [];
    const overlay: boolean[] = [];
    const smsContainer: boolean[] = [];
    const dialogBoundary: boolean[] = [];
    const smsTexts: string[] = [];
    const smsTitle: boolean[] = [];
    const smsInput: boolean[] = [];
    const smsAction: boolean[] = [];
    for (let index = 0; index < nodes.nodeType.length; index++) {
      const parent = nodes.parentIndex[index]!;
      const box = layouts.get(index);
      const styles =
        box === undefined ? [] : layout.styles[box]!.map((value) => snapshot.strings[value]);
      hidden[index] =
        (parent >= 0 && hidden[parent] === true) ||
        styles[0] === 'none' ||
        (!!styles[1] && styles[1] !== 'visible') ||
        (!!styles[2] && Number(styles[2]) === 0);
      inClosed[index] = closed.has(index) || (parent >= 0 && inClosed[parent] === true);
      const name = snapshot.strings[nodes.nodeName[index]!];
      let prose = name === 'TEXTAREA';
      let semanticOverlay = name === 'DIALOG';
      const attributes = nodes.attributes[index] ?? [];
      let hiddenInput = false;
      for (let offset = 0; offset < attributes.length; offset += 2) {
        const name = snapshot.strings[attributes[offset]!];
        const value = snapshot.strings[attributes[offset + 1]!];
        semanticOverlay ||=
          (name === 'role' && value === 'dialog') || (name === 'aria-modal' && value === 'true');
        hiddenInput ||= name === 'type' && value === 'hidden';
        prose ||=
          name === 'contenteditable' ||
          (name === 'data-e2e' && ['comment-item', 'comment-reply-item'].includes(value!)) ||
          (name === 'id' && value?.startsWith('aaas-outreach-pause-') === true);
      }
      excluded[index] = prose || (parent >= 0 && excluded[parent] === true);
      dialogBoundary[index] = semanticOverlay;
      const bounds = box === undefined ? undefined : layout.bounds[box];
      visible[index] = !hidden[index] && !!bounds && bounds[2]! > 0 && bounds[3]! > 0;
      overlay[index] =
        visible[index] &&
        (semanticOverlay ||
          ((styles[3] === 'fixed' || styles[3] === 'absolute') &&
            bounds![2]! > 100 &&
            bounds![3]! > 80));
      smsContainer[index] =
        visible[index] &&
        !excluded[index] &&
        !['HTML', 'BODY', '#document'].includes(name!) &&
        (overlay[index] ||
          (document > 0 && hosts.has(document) && bounds![2]! > 100 && bounds![3]! > 80));
      media[index] =
        visible[index] && !excluded[index] && ['IMG', 'CANVAS', 'IFRAME'].includes(name!);
      texts[index] =
        nodes.nodeType[index] === 3 && visible[index] && !excluded[index]
          ? (snapshot.strings[nodes.nodeValue[index]!] ?? '').slice(0, 801)
          : '';
      smsTitle[index] = smsVerificationTitle.test(texts[index]!);
      smsTexts[index] = texts[index]!;
      smsInput[index] = visible[index] && !excluded[index] && name === 'INPUT' && !hiddenInput;
      smsAction[index] = smsVerificationAction.test(texts[index]!);
    }
    for (let index = texts.length - 1; index >= 0; index--) {
      // An exact title/action may itself be composed of several visible spans.
      smsTitle[index] ||= smsVerificationTitle.test(smsTexts[index]!);
      smsAction[index] ||= smsVerificationAction.test(smsTexts[index]!);
      const parent = nodes.parentIndex[index]!;
      if (parent >= 0 && !hidden[parent] && !excluded[parent]) {
        // Keep an overflow character, so a large page cannot masquerade as
        // a compact dialog after truncation.
        texts[parent] = (texts[index]! + texts[parent]!).slice(0, 801);
        media[parent] ||= media[index]!;
        // Independent semantic dialogs must not lend their title or controls
        // to a sibling dialog through a shared fixed backdrop.
        if (!dialogBoundary[index]) {
          smsTexts[parent] = (smsTexts[index]! + smsTexts[parent]!).slice(0, 801);
          smsTitle[parent] ||= smsTitle[index]!;
          smsInput[parent] ||= smsInput[index]!;
          smsAction[parent] ||= smsAction[index]!;
        }
      }
    }
    const scanOverlay: boolean[] = [];
    const smsOverlay: boolean[] = [];
    for (let index = 0; index < texts.length; index++) {
      const parent = nodes.parentIndex[index]!;
      const text = texts[index]!.replace(/\s+/g, ' ').trim();
      const own =
        overlay[index] &&
        media[index] &&
        texts[index]!.length <= 800 &&
        /扫码/.test(text) &&
        /验证/.test(text);
      scanOverlay[index] = own || (parent >= 0 && scanOverlay[parent] === true);
      const sms =
        smsContainer[index] &&
        texts[index]!.length <= 800 &&
        smsTitle[index] &&
        smsInput[index] &&
        smsAction[index];
      smsOverlay[index] = sms || (parent >= 0 && smsOverlay[parent] === true);
      summary.scan_overlay += Number(own);
      summary.closed_scan_overlay += Number(own && inClosed[index]);
      summary.sms_overlay += Number(sms);
      summary.closed_sms_overlay += Number(sms && inClosed[index]);
    }
    return { nodes, visible, excluded, inClosed, texts, scanOverlay, smsOverlay };
  });
  const displayedDocument = (document: number, seen = new Set<number>()): boolean => {
    if (seen.has(document)) return false;
    seen.add(document);
    const host = hosts.get(document);
    return host
      ? documents[host.document]!.visible[host.node] === true &&
          displayedDocument(host.document, seen)
      : document === 0;
  };
  let found: string | undefined;
  for (const [documentIndex, doc] of documents.entries()) {
    if (!displayedDocument(documentIndex)) continue;
    for (let index = 0; index < doc.texts.length; index++) {
      if (!doc.visible[index] || doc.excluded[index]) continue;
      if (doc.smsOverlay[index]) {
        summary.titles++;
        found = 'snapshot-sms-verification-overlay';
      }
      const text = doc.texts[index]!;
      if (doc.nodes.nodeType![index] === 3) {
        summary.device_text += Number(/设备.{0,3}验证/.test(text));
        summary.security_text += Number(/安全验证/.test(text));
        summary.scan_text += Number(/扫码/.test(text));
        summary.verify_text += Number(/验证/.test(text));
      }
      if (
        (doc.inClosed[index] && deviceVerificationTitle.test(text)) ||
        (/验证/.test(text) && doc.scanOverlay[index])
      ) {
        summary.titles++;
        found = deviceVerificationTitle.test(text)
          ? 'closed-shadow-device-verification-title'
          : 'snapshot-scan-verification-overlay-instruction';
      }
    }
  }
  return { rule: found, summary };
}
