import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64, downsampleFloat, floatToPcm16, pcm16ToWav } from "./pcm.js";

describe("PCM / WAV 工具", () => {
  it("floatToPcm16 写入 little-endian 有符号 16 位并钳制范围", () => {
    const bytes = floatToPcm16(new Float32Array([0, 1, -1, 2]));
    const view = new DataView(bytes.buffer);
    expect(view.getInt16(0, true)).toBe(0);
    expect(view.getInt16(2, true)).toBe(0x7fff);
    expect(view.getInt16(4, true)).toBe(-0x8000);
    expect(view.getInt16(6, true)).toBe(0x7fff);
  });

  it("downsampleFloat 48k → 16k 输出约三分之一长度", () => {
    const input = new Float32Array(480).fill(0.5);
    const output = downsampleFloat(input, 48_000, 16_000);
    expect(output.length).toBe(160);
    expect(output[0]).toBeCloseTo(0.5);
  });

  it("pcm16ToWav 生成合法 RIFF/WAVE 头", () => {
    const wav = pcm16ToWav(new Uint8Array([1, 2, 3, 4]), 16_000);
    expect(wav.byteLength).toBe(48);
    const text = new TextDecoder().decode(wav.subarray(0, 12));
    expect(text.slice(0, 4)).toBe("RIFF");
    expect(text.slice(8)).toBe("WAVE");
    const view = new DataView(wav.buffer);
    expect(view.getUint32(4, true)).toBe(40);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(40, true)).toBe(4);
  });

  it("base64 往返不丢字节", () => {
    const bytes = new Uint8Array(1024);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 256;
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });
});
