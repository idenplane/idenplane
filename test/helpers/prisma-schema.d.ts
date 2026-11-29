export interface SchemaField {
  name: string;
  type: string;
  list: boolean;
  optional: boolean;
  hasDefault: boolean;
  defaultText?: string;
  scalar: boolean;
  maxLength?: number;
}
export interface SchemaModel {
  name: string;
  fields: SchemaField[];
}
export interface PrismaSchema {
  models: Map<string, SchemaModel>;
  enums: Map<string, string[]>;
}
export declare function readPrismaSchema(path?: string): PrismaSchema;
