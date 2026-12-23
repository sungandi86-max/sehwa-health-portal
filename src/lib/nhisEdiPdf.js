import { extractNhisEdiLayout, NhisEdiFormatError } from "./nhisEdiPdfLayout.js";

export async function readNhisEdiPdf(file) {
  if (!file || !/\.pdf$/i.test(file.name) || !file.size || file.size > 8 * 1024 * 1024) {
    throw new Error("8MB 이하의 PDF 파일을 선택해 주세요.");
  }
  const [{ getDocument, GlobalWorkerOptions }, { default: worker }] = await Promise.all([
    import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  GlobalWorkerOptions.workerSrc = worker;
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0, isEvalSupported: false,
    disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, enableXfa: false, stopAtErrors: true });
  try {
    const document = await task.promise.catch(() => { throw new Error("PDF를 읽을 수 없습니다. 잠금이 없는 EDI 원본을 선택해 주세요."); });
    return await extractNhisEdiLayout(document);
  } catch (error) {
    if (error instanceof NhisEdiFormatError) throw error;
    throw new Error("PDF 텍스트를 읽을 수 없습니다. 잠금이 없는 EDI 원본을 선택해 주세요.");
  } finally {
    await task.destroy();
  }
}
