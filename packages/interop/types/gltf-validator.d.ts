/** Types for the official Khronos `gltf-validator` npm package (2.0.0-dev.3.x), from its README and validation.schema.json. */
declare module "gltf-validator" {
  /** 0 = error, 1 = warning, 2 = information, 3 = hint. */
  export type Severity = 0 | 1 | 2 | 3;

  export interface ValidationMessage {
    code: string;
    message: string;
    severity: Severity;
    pointer?: string;
    offset?: number;
  }

  export interface ValidationIssues {
    numErrors: number;
    numWarnings: number;
    numInfos: number;
    numHints: number;
    messages: ValidationMessage[];
    truncated: boolean;
  }

  export interface ValidationInfo {
    version?: string;
    generator?: string;
    extensionsUsed?: string[];
    extensionsRequired?: string[];
    resources?: { pointer: string; mimeType?: string; storage: string; uri?: string; byteLength?: number }[];
    animationCount: number;
    materialCount: number;
    hasMorphTargets: boolean;
    hasSkins: boolean;
    hasTextures: boolean;
    hasDefaultScene: boolean;
    drawCallCount: number;
    totalVertexCount: number;
    totalTriangleCount: number;
    maxUVs: number;
    maxInfluences: number;
    maxAttributes: number;
  }

  export interface ValidationReport {
    uri: string;
    mimeType?: string;
    validatorVersion: string;
    validatedAt?: string;
    issues: ValidationIssues;
    info?: ValidationInfo;
  }

  export type ExternalResourceFunction = (uri: string) => Promise<Uint8Array>;

  export interface ValidationOptions {
    uri?: string;
    format?: "glb" | "gltf";
    externalResourceFunction?: ExternalResourceFunction;
    writeTimestamp?: boolean;
    maxIssues?: number;
    ignoredIssues?: string[];
    onlyIssues?: string[];
    severityOverrides?: Record<string, Severity>;
  }

  export function version(): string;
  export function supportedExtensions(): string[];
  export function validateBytes(data: Uint8Array, options?: ValidationOptions): Promise<ValidationReport>;
  export function validateString(json: string, options?: ValidationOptions): Promise<ValidationReport>;

  const validator: {
    version: typeof version;
    supportedExtensions: typeof supportedExtensions;
    validateBytes: typeof validateBytes;
    validateString: typeof validateString;
  };
  export default validator;
}
