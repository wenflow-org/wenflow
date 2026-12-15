/**
 * T7-03 / S-6：纯文本编码（UTF-16 BOM / GBK）与 ZIP 解压上限。
 */
import fs from 'fs';
import path from 'path';
import { decodePlainTextBuffer, detectDocumentFormatMismatch, parseDocument, rejectMessageFor } from '../document-parser';

const FIXTURE_DOCX = path.join(__dirname, 'fixtures', 'sample.docx');
const CN = '中文测试内容'; // GBK: d6d0 cec4 b2e2 cad4 c4da c8dd
const GBK_CN = Buffer.from('d6d0cec4b2e2cad4c4dac8dd', 'hex');

describe('T7-03：纯文本编码兼容', () => {
  it('UTF-16LE BOM 的 .txt 不再被 looksBinary 判成二进制，正常抽取正文', async () => {
    const text = '这是一份用 Windows 记事本 Unicode 保存的笔记。'.repeat(8);
    const buffer = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    expect(detectDocumentFormatMismatch(buffer, '.txt')).toBe(false);
    const result = await parseDocument(buffer, '笔记.txt');
    expect(result.status).toBe('ok');
    expect(result.markdown).toBe(text);
    expect(result.markdown.charCodeAt(0)).not.toBe(0xfeff);
  });

  it('UTF-16BE BOM 的 .md 正确解码并按标题建锚点', async () => {
    const text = '# 中文标题\n\n这是正文内容，用来验证大端 UTF-16 解码是否正确。'.repeat(4);
    const le = Buffer.from(text, 'utf16le');
    const be = Buffer.alloc(le.length);
    for (let i = 0; i + 1 < le.length; i += 2) {
      be[i] = le[i + 1];
      be[i + 1] = le[i];
    }
    const buffer = Buffer.concat([Buffer.from([0xfe, 0xff]), be]);
    const result = await parseDocument(buffer, '讲义.md');
    expect(result.status).toBe('ok');
    expect(result.markdown).toContain('# 中文标题');
    expect(result.anchors[0]?.heading).toBe('中文标题');
  });

  it('GBK 编码的 .txt 回退解码为中文而不是 U+FFFD 乱码', async () => {
    const buffer = Buffer.concat(Array.from({ length: 20 }, () => GBK_CN));
    expect(buffer.toString('utf8')).toContain('\uFFFD');
    const decoded = decodePlainTextBuffer(buffer);
    expect(decoded).toBe(CN.repeat(20));
    const result = await parseDocument(buffer, '旧笔记.txt');
    expect(result.status).toBe('ok');
    expect(result.markdown).toBe(CN.repeat(20));
  });

  it('真实二进制（无 BOM、含 NUL）仍被拒为 format_mismatch', async () => {
    const binary = Buffer.from([0x25, 0x00, 0x50, 0x44]);
    expect(detectDocumentFormatMismatch(binary, '.txt')).toBe(true);
    const result = await parseDocument(binary, 'x.txt');
    expect(result.rejectReason).toBe('format_mismatch');
  });
});

describe('S-6：ZIP 解压上限', () => {
  it('超过 maxUncompressedBytes 的 docx 被拒为 decompression_limit 且带用户文案', async () => {
    const previous = process.env.MATERIAL_MAX_UNCOMPRESSED_BYTES;
    process.env.MATERIAL_MAX_UNCOMPRESSED_BYTES = '100';
    try {
      const result = await parseDocument(fs.readFileSync(FIXTURE_DOCX), '样本文档.docx');
      expect(result.status).toBe('rejected');
      expect(result.rejectReason).toBe('decompression_limit');
      expect(result.message).toBe(rejectMessageFor('decompression_limit'));
      expect(result.message).toContain('解压后内容');
    } finally {
      if (previous === undefined) delete process.env.MATERIAL_MAX_UNCOMPRESSED_BYTES;
      else process.env.MATERIAL_MAX_UNCOMPRESSED_BYTES = previous;
    }
  });

  it('默认上限下同一 docx 正常解析（不误伤正常文件）', async () => {
    const result = await parseDocument(fs.readFileSync(FIXTURE_DOCX), '样本文档.docx');
    expect(result.status).toBe('ok');
  });
});