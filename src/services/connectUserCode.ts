import { sha256HexFromBytes } from "../utils/sha256";

const USER_CODE_CONTEXT = "systemsculpt-connect-user-code-v1\n";
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const USER_CODE_LENGTH = 8;

export async function deriveConnectUserCode(challenge: string): Promise<string> {
  const hex = await sha256HexFromBytes(new TextEncoder().encode(USER_CODE_CONTEXT + challenge));
  let code = "";
  let buffer = 0;
  let bits = 0;
  let index = 0;
  while (code.length < USER_CODE_LENGTH) {
    buffer = ((buffer << 8) | Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)) & 0xffff;
    index += 1;
    bits += 8;
    while (bits >= 5 && code.length < USER_CODE_LENGTH) {
      bits -= 5;
      code += ALPHABET[(buffer >> bits) & 31];
    }
  }
  return code;
}

export function formatConnectUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
