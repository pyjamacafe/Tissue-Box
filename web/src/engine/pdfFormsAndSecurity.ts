import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFOptionList,
  PDFRadioGroup,
  PDFTextField,
} from 'pdf-lib';
import type {
  PDFDocumentMetadata,
  PDFFormFieldKind,
  PDFNormalizedRect,
  PDFSecurityOptions,
  PDFStoredFormField,
} from '../types/model';
import { base64ToBytes, bytesToBase64 } from './wbCodec';

// MARK: - Exported Types

export interface PDFFormWidget {
  id: string;
  fieldName: string;
  pageIndex: number;
  kind: PDFFormFieldKind;
  /** Normalized `[0..1]` rectangle in top-left page-local coordinates (accounts for CropBox & rotation). */
  rect: PDFNormalizedRect;
  /** Choice options for dropdowns/lists or export values for radio groups. */
  options: string[];
  /** Export "ON" state string for radio/checkbox widgets. */
  onValue?: string;
  isMultiline: boolean;
  isReadOnly: boolean;
  defaultTextValue: string;
  defaultBoolValue: boolean;
}

export interface PDFDocumentInfo {
  metadata: PDFDocumentMetadata;
  pageCount: number;
  fileSizeBytes: number;
  pdfVersion: string;
  isEncrypted: boolean;
  allowsPrinting: boolean;
  allowsCopying: boolean;
  firstPageSizePt: { width: number; height: number };
}

export type PDFUnlockResult =
  | { status: 'ok'; bytes: Uint8Array; pageCount: number; password?: string }
  | { status: 'password_required'; incorrectPassword?: boolean }
  | { status: 'error'; message: string };

export interface PDFEncryptResult {
  bytes: Uint8Array;
  encrypted: boolean;
  note?: string;
}

// MARK: - Lazily Loaded pdf.js Runtime (matches pdfRenderer.ts worker setup)

type PdfJsModule = typeof import('pdfjs-dist');
type PDFDocumentLoadingTask = import('pdfjs-dist/types/src/display/api').PDFDocumentLoadingTask;
type PDFDocumentProxy = import('pdfjs-dist/types/src/display/api').PDFDocumentProxy;

let pdfJsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      const [pdfjs, workerUrlMod] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      const workerSrc = workerUrlMod.default;
      if (pdfjs.GlobalWorkerOptions && workerSrc) {
        pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
      }
      return pdfjs;
    })();
  }
  return pdfJsPromise;
}

function cloneBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(value, 0), 1);
}

function parsePDFHeaderVersion(bytes: Uint8Array): string {
  const headerLen = Math.min(bytes.length, 32);
  let header = '';
  for (let i = 0; i < headerLen; i++) {
    header += String.fromCharCode(bytes[i]);
  }
  const match = header.match(/%PDF-(\d+\.\d+)/);
  return match ? match[1] : '1.4';
}

// MARK: - Password Detection & Unlocking

/**
 * Checks whether `bytes` is a password-protected PDF and optionally unlocks it using `password`.
 * Uses `pdfjs-dist` to distinguish `NEED_PASSWORD` vs `INCORRECT_PASSWORD`.
 * When unlocked with a password, verifies structure with `pdf-lib` and preserves clean bytes
 * (along with the session `password` if the PDF stream remains encrypted for `pdf.js`).
 */
export async function checkAndUnlockPDF(
  bytes: Uint8Array,
  password?: string
): Promise<PDFUnlockResult> {
  if (!bytes || bytes.byteLength === 0) {
    return { status: 'error', message: 'Empty PDF data.' };
  }

  let loadingTask: PDFDocumentLoadingTask | null = null;
  let docProxy: PDFDocumentProxy | null = null;

  try {
    const pdfjs = await loadPdfJs();
    const dataCopy = cloneBytes(bytes);
    loadingTask = pdfjs.getDocument({
      data: dataCopy,
      ...(password !== undefined ? { password } : {}),
    });
    docProxy = await loadingTask.promise;
    const pageCount = docProxy.numPages;

    // Check whether pdf-lib sees unencrypted bytes or an encrypted stream.
    let outputBytes = bytes;
    try {
      const libDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      if (!libDoc.isEncrypted) {
        outputBytes = bytes;
      }
    } catch {
      // Keep original bytes; pdf.js can still render using the verified session password.
    }

    return {
      status: 'ok',
      bytes: outputBytes,
      pageCount,
      ...(password !== undefined ? { password } : {}),
    };
  } catch (err: unknown) {
    const pdfjs = await loadPdfJs().catch(() => null);
    const e = err as { name?: string; code?: number; message?: string } | null;
    const isPasswordErr =
      Boolean(e && e.name === 'PasswordException') ||
      Boolean(pdfjs && err instanceof pdfjs.PasswordException);

    if (isPasswordErr) {
      const incorrectCode = pdfjs?.PasswordResponses?.INCORRECT_PASSWORD ?? 2;
      const incorrectPassword = e?.code === incorrectCode || (password !== undefined && password.length > 0);
      return {
        status: 'password_required',
        incorrectPassword,
      };
    }

    const message = e?.message || 'Unable to open PDF document.';
    return { status: 'error', message };
  } finally {
    if (docProxy) {
      await docProxy.cleanup().catch(() => {});
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {});
    }
  }
}

// MARK: - AcroForm Widget Extraction

interface RawPdfJsOption {
  exportValue?: string;
  displayValue?: string;
}

interface RawPdfJsWidgetAnnotation {
  id?: string;
  subtype?: string;
  annotationType?: number;
  rect?: number[];
  hidden?: boolean;
  fieldName?: string;
  fieldType?: string;
  fieldValue?: unknown;
  defaultFieldValue?: unknown;
  readOnly?: boolean;
  multiLine?: boolean;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: Array<RawPdfJsOption | string>;
}

/**
 * Extracts interactive AcroForm widgets (`Tx`, `Btn` checkbox/radio, `Ch` select/choice)
 * from a base64-encoded PDF via `pdfjs-dist`, mapped to normalized `[0..1]` top-left coordinates.
 */
export async function extractPDFFormWidgets(
  pdfDataBase64: string,
  password?: string
): Promise<PDFFormWidget[]> {
  if (!pdfDataBase64) return [];
  const bytes = base64ToBytes(pdfDataBase64);
  if (bytes.byteLength === 0) return [];

  let loadingTask: PDFDocumentLoadingTask | null = null;
  let docProxy: PDFDocumentProxy | null = null;

  try {
    const pdfjs = await loadPdfJs();
    loadingTask = pdfjs.getDocument({
      data: cloneBytes(bytes),
      ...(password ? { password } : {}),
    });
    docProxy = await loadingTask.promise;

    const widgets: PDFFormWidget[] = [];
    const radioOptionsByField = new Map<string, string[]>();

    for (let pageIndex = 0; pageIndex < docProxy.numPages; pageIndex++) {
      const page = await docProxy.getPage(pageIndex + 1);
      const viewport = page.getViewport({ scale: 1 });
      const vw = Math.max(viewport.width, 1);
      const vh = Math.max(viewport.height, 1);

      const annotations = (await page.getAnnotations({ intent: 'display' })) as RawPdfJsWidgetAnnotation[];
      if (!Array.isArray(annotations) || annotations.length === 0) continue;

      for (let annotIndex = 0; annotIndex < annotations.length; annotIndex++) {
        const annot = annotations[annotIndex];
        if (!annot || annot.hidden) continue;

        const isWidget =
          annot.subtype === 'Widget' || annot.annotationType === pdfjs.AnnotationType.WIDGET;
        if (!isWidget) continue;

        if (!Array.isArray(annot.rect) || annot.rect.length < 4) continue;
        const [rx1, ry1, rx2, ry2] = annot.rect;

        let vx1: number;
        let vy1: number;
        let vx2: number;
        let vy2: number;

        const vpAny = viewport as unknown as {
          convertToViewportRectangle?: (rect: number[]) => number[];
        };
        if (typeof vpAny.convertToViewportRectangle === 'function') {
          const vpRect = vpAny.convertToViewportRectangle([rx1, ry1, rx2, ry2]);
          vx1 = Number(vpRect[0]) || 0;
          vy1 = Number(vpRect[1]) || 0;
          vx2 = Number(vpRect[2]) || 0;
          vy2 = Number(vpRect[3]) || 0;
        } else {
          const p1 = viewport.convertToViewportPoint(rx1, ry1);
          const p2 = viewport.convertToViewportPoint(rx2, ry2);
          vx1 = Number(p1[0]) || 0;
          vy1 = Number(p1[1]) || 0;
          vx2 = Number(p2[0]) || 0;
          vy2 = Number(p2[1]) || 0;
        }

        const minX = Math.min(vx1, vx2);
        const maxX = Math.max(vx1, vx2);
        const minY = Math.min(vy1, vy2);
        const maxY = Math.max(vy1, vy2);

        const nx = clamp01(minX / vw);
        const ny = clamp01(minY / vh);
        const nw = clamp01((maxX - minX) / vw);
        const nh = clamp01((maxY - minY) / vh);
        if (nw <= 0.0005 || nh <= 0.0005) continue;

        const rect: PDFNormalizedRect = {
          x: nx,
          y: ny,
          width: Math.min(nw, 1 - nx),
          height: Math.min(nh, 1 - ny),
        };

        const rawFieldName = typeof annot.fieldName === 'string' ? annot.fieldName.trim() : '';
        const fieldName = rawFieldName || `field_p${pageIndex}_${annotIndex}`;
        const widgetId = annot.id ? `p${pageIndex}-${annot.id}` : `p${pageIndex}-${fieldName}-${annotIndex}`;
        const isReadOnly = Boolean(annot.readOnly);

        if (annot.fieldType === 'Tx') {
          const rawVal =
            typeof annot.fieldValue === 'string'
              ? annot.fieldValue
              : typeof annot.defaultFieldValue === 'string'
                ? annot.defaultFieldValue
                : '';
          widgets.push({
            id: widgetId,
            fieldName,
            pageIndex,
            kind: 'text',
            rect,
            options: [],
            isMultiline: Boolean(annot.multiLine),
            isReadOnly,
            defaultTextValue: rawVal,
            defaultBoolValue: false,
          });
        } else if (annot.fieldType === 'Btn') {
          if (annot.pushButton) continue;

          if (annot.radioButton) {
            const onValue =
              (typeof annot.buttonValue === 'string' && annot.buttonValue.trim()) ||
              (typeof annot.exportValue === 'string' && annot.exportValue.trim()) ||
              `Option_${annotIndex}`;
            const fieldVal = typeof annot.fieldValue === 'string' ? annot.fieldValue : '';
            const isSelected = Boolean(fieldVal && fieldVal === onValue);

            const group = radioOptionsByField.get(fieldName) ?? [];
            if (!group.includes(onValue)) {
              group.push(onValue);
              radioOptionsByField.set(fieldName, group);
            }

            widgets.push({
              id: widgetId,
              fieldName,
              pageIndex,
              kind: 'radio',
              rect,
              options: [],
              onValue,
              isMultiline: false,
              isReadOnly,
              defaultTextValue: isSelected ? onValue : fieldVal,
              defaultBoolValue: isSelected,
            });
          } else {
            const onValue =
              (typeof annot.exportValue === 'string' && annot.exportValue.trim()) || 'Yes';
            const fv = annot.fieldValue;
            const isChecked =
              fv === true ||
              (typeof fv === 'string' && fv.trim() !== '' && fv.trim().toLowerCase() !== 'off');

            widgets.push({
              id: widgetId,
              fieldName,
              pageIndex,
              kind: 'checkbox',
              rect,
              options: [],
              onValue,
              isMultiline: false,
              isReadOnly,
              defaultTextValue: '',
              defaultBoolValue: isChecked,
            });
          }
        } else if (annot.fieldType === 'Ch') {
          const options: string[] = [];
          if (Array.isArray(annot.options)) {
            for (const entry of annot.options) {
              if (typeof entry === 'string') {
                const s = entry.trim();
                if (s && !options.includes(s)) options.push(s);
              } else if (entry && typeof entry === 'object') {
                const val = (entry.displayValue ?? entry.exportValue ?? '').trim();
                if (val && !options.includes(val)) options.push(val);
              }
            }
          }

          let defaultTextValue = '';
          if (Array.isArray(annot.fieldValue) && annot.fieldValue.length > 0) {
            defaultTextValue = String(annot.fieldValue[0] ?? '');
          } else if (typeof annot.fieldValue === 'string') {
            defaultTextValue = annot.fieldValue;
          } else if (typeof annot.defaultFieldValue === 'string') {
            defaultTextValue = annot.defaultFieldValue;
          }

          widgets.push({
            id: widgetId,
            fieldName,
            pageIndex,
            kind: 'choice',
            rect,
            options,
            isMultiline: false,
            isReadOnly,
            defaultTextValue,
            defaultBoolValue: false,
          });
        }
      }
    }

    // Populate aggregated radio export values onto every radio widget in the same group.
    if (radioOptionsByField.size > 0) {
      for (const widget of widgets) {
        if (widget.kind === 'radio') {
          const group = radioOptionsByField.get(widget.fieldName);
          if (group) widget.options = [...group];
        }
      }
    }

    return widgets;
  } catch {
    return [];
  } finally {
    if (docProxy) {
      await docProxy.cleanup().catch(() => {});
    }
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {});
    }
  }
}

// MARK: - Document Inspection

/**
 * Inspects a PDF document via `pdf-lib` (and header version parsing), overlaying any
 * user-edited `overrideMetadata` fields for display in the Document Inspector (`⌘I`).
 */
export async function inspectPDFDocument(
  pdfDataBase64: string,
  overrideMetadata?: PDFDocumentMetadata | null
): Promise<PDFDocumentInfo> {
  const emptyMeta: PDFDocumentMetadata = {
    title: overrideMetadata?.title ?? '',
    author: overrideMetadata?.author ?? '',
    subject: overrideMetadata?.subject ?? '',
    keywords: overrideMetadata?.keywords ?? '',
  };

  if (!pdfDataBase64) {
    return {
      metadata: emptyMeta,
      pageCount: 0,
      fileSizeBytes: 0,
      pdfVersion: '1.4',
      isEncrypted: false,
      allowsPrinting: true,
      allowsCopying: true,
      firstPageSizePt: { width: 0, height: 0 },
    };
  }

  const bytes = base64ToBytes(pdfDataBase64);
  const pdfVersion = parsePDFHeaderVersion(bytes);

  try {
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });

    const pageCount = doc.getPageCount();
    let firstPageSizePt = { width: 0, height: 0 };
    if (pageCount > 0) {
      const page = doc.getPage(0);
      const crop = page.getCropBox();
      const media = page.getMediaBox();
      const rawW = crop && crop.width > 0 ? crop.width : media.width;
      const rawH = crop && crop.height > 0 ? crop.height : media.height;
      const rot = (((page.getRotation()?.angle ?? 0) % 360) + 360) % 360;
      firstPageSizePt =
        rot === 90 || rot === 270
          ? { width: rawH, height: rawW }
          : { width: rawW, height: rawH };
    }

    const baseMeta: PDFDocumentMetadata = {
      title: doc.getTitle() ?? '',
      author: doc.getAuthor() ?? '',
      subject: doc.getSubject() ?? '',
      keywords: doc.getKeywords() ?? '',
    };

    const mergedMeta: PDFDocumentMetadata = {
      title: overrideMetadata?.title ? overrideMetadata.title : baseMeta.title,
      author: overrideMetadata?.author ? overrideMetadata.author : baseMeta.author,
      subject: overrideMetadata?.subject ? overrideMetadata.subject : baseMeta.subject,
      keywords: overrideMetadata?.keywords ? overrideMetadata.keywords : baseMeta.keywords,
    };

    return {
      metadata: mergedMeta,
      pageCount,
      fileSizeBytes: bytes.byteLength,
      pdfVersion,
      isEncrypted: doc.isEncrypted,
      allowsPrinting: true,
      allowsCopying: true,
      firstPageSizePt,
    };
  } catch {
    return {
      metadata: emptyMeta,
      pageCount: 0,
      fileSizeBytes: bytes.byteLength,
      pdfVersion,
      isEncrypted: false,
      allowsPrinting: true,
      allowsCopying: true,
      firstPageSizePt: { width: 0, height: 0 },
    };
  }
}

// MARK: - Writing Form Values & Document Metadata to PDF

/**
 * Applies user-entered AcroForm field values and editable Document Inspector metadata
 * to a PDF byte array using `pdf-lib`. Missing or incompatible fields are skipped safely
 * so PDF export never fails on non-standard form trees.
 */
export async function applyFormFieldsAndMetadataToPDF(
  pdfBytes: Uint8Array,
  formFields: PDFStoredFormField[],
  metadata?: PDFDocumentMetadata | null
): Promise<Uint8Array> {
  if (!pdfBytes || pdfBytes.byteLength === 0) return pdfBytes;
  if (formFields.length === 0 && !metadata) return pdfBytes;

  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });

    if (formFields.length > 0) {
      try {
        const form = doc.getForm();
        for (const stored of formFields) {
          try {
            const field = form.getFieldMaybe(stored.fieldName);
            if (!field) continue;

            if (stored.kind === 'text') {
              const tf = field instanceof PDFTextField ? field : form.getTextField(stored.fieldName);
              tf.setText(stored.textValue ?? '');
            } else if (stored.kind === 'checkbox') {
              const cb = field instanceof PDFCheckBox ? field : form.getCheckBox(stored.fieldName);
              if (stored.boolValue) {
                cb.check();
              } else {
                cb.uncheck();
              }
            } else if (stored.kind === 'radio') {
              const rg =
                field instanceof PDFRadioGroup ? field : form.getRadioGroup(stored.fieldName);
              if (stored.textValue) {
                rg.select(stored.textValue);
              } else {
                rg.clear();
              }
            } else if (stored.kind === 'choice') {
              if (field instanceof PDFDropdown) {
                if (stored.textValue) {
                  field.select(stored.textValue);
                } else {
                  field.clear();
                }
              } else if (field instanceof PDFOptionList) {
                if (stored.textValue) {
                  field.select(stored.textValue);
                } else {
                  field.clear();
                }
              } else {
                // Fallback try dropdown, then option list
                try {
                  const dd = form.getDropdown(stored.fieldName);
                  if (stored.textValue) dd.select(stored.textValue);
                  else dd.clear();
                } catch {
                  const ol = form.getOptionList(stored.fieldName);
                  if (stored.textValue) ol.select(stored.textValue);
                  else ol.clear();
                }
              }
            }
          } catch {
            // Skip incompatible or read-only field without aborting export.
          }
        }
        try {
          form.updateFieldAppearances();
        } catch {
          // Some PDFs use custom font encodings that cannot regenerate appearances cleanly.
        }
      } catch {
        // Document has no AcroForm dictionary.
      }
    }

    if (metadata) {
      doc.setTitle(metadata.title);
      doc.setAuthor(metadata.author);
      doc.setSubject(metadata.subject);
      const keywords = metadata.keywords
        .split(',')
        .map((k) => k.trim())
        .filter((k) => k.length > 0);
      doc.setKeywords(keywords);
    }

    return await doc.save();
  } catch {
    return pdfBytes;
  }
}

// MARK: - Web Export Encryption Helper

export function isPDFSecurityEnabled(security?: PDFSecurityOptions | null): boolean {
  if (!security) return false;
  return security.userPassword.length > 0 || security.ownerPassword.length > 0;
}

export function encodePDFBytesToBase64(bytes: Uint8Array): string {
  return bytesToBase64(bytes);
}

/**
 * Web export security handler.
 * Because `pdf-lib` does not natively implement PDF RC4/AES stream encryption, this function
 * intentionally preserves valid, uncorrupted PDF bytes and reports a clear capability note
 * when encryption was requested on the Web.
 */
export async function encryptPDFBytesWeb(
  pdfBytes: Uint8Array,
  security: PDFSecurityOptions
): Promise<PDFEncryptResult> {
  if (!isPDFSecurityEnabled(security)) {
    return { bytes: pdfBytes, encrypted: false };
  }

  return {
    bytes: pdfBytes,
    encrypted: false,
    note: 'Password encryption on export is supported natively on macOS/iPadOS; Web exported PDF with metadata intact.',
  };
}
