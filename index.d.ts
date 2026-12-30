export interface Finding {
  file: string;
  line: number;
  /** `broken` fails today. `likely` depends on something buildrot cannot see. */
  level: 'broken' | 'likely';
  rule: 'image-gone' | 'repository-gone' | 'packages-gone';
  image: string;
  message: string;
  fix: string;
}
export interface Unknown { file: string; line: number; image: string; reason: string; }
export interface Result {
  files: number;
  /** Live lookups that decided a result. */
  checked: number;
  /** Lookups that got no usable answer. */
  failed: number;
  findings: Finding[];
  unknown: Unknown[];
}
export interface Options {
  ignore?: string | string[];
  timeout?: number;
  concurrency?: number;
  fetch?: typeof fetch;
}
export function scan(paths?: string | string[], options?: Options): Promise<Result>;
