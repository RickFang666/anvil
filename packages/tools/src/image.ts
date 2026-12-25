import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { ImageContent } from "@anvil-agent/llm";

/** The largest image a tool or a flag hands to the model. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const MIME_TYPES: Readonly<Record<string, string>> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
};

/** The mime type the extension names, or undefined when the path is not an image. */
export function imageMimeType(path: string): string | undefined {
	return MIME_TYPES[extname(path).toLowerCase()];
}

export function imageContent(bytes: Uint8Array, mimeType: string): ImageContent {
	return { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType };
}

/** Read an image off disk as a content block, refusing a file past the size cap. */
export async function readImageFile(path: string): Promise<ImageContent> {
	const mimeType = imageMimeType(path);
	if (mimeType === undefined) throw new Error(`${path} is not a png, jpeg, gif or webp image`);
	const bytes = await readFile(path);
	if (bytes.byteLength > MAX_IMAGE_BYTES) {
		throw new Error(`${path} is ${bytes.byteLength} bytes; an image may be at most ${MAX_IMAGE_BYTES}`);
	}
	return imageContent(bytes, mimeType);
}
