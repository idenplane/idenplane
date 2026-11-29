"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readPrismaSchema = readPrismaSchema;
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const SCALARS = new Set([
    'String',
    'Int',
    'BigInt',
    'Float',
    'Decimal',
    'Boolean',
    'DateTime',
    'Json',
    'Bytes',
]);
function defaultOf(attributes) {
    const start = attributes.indexOf('@default(');
    if (start < 0)
        return undefined;
    let depth = 0;
    for (let i = start + '@default'.length; i < attributes.length; i++) {
        const ch = attributes[i];
        if (ch === '(')
            depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) {
                return attributes.slice(start + '@default('.length, i);
            }
        }
    }
    return undefined;
}
function readPrismaSchema(path = (0, node_path_1.join)(__dirname, '..', '..', 'prisma', 'schema.prisma')) {
    const text = (0, node_fs_1.readFileSync)(path, 'utf8');
    const lines = text.split(/\r?\n/);
    const enums = new Map();
    const rawModels = [];
    let block = null;
    for (const raw of lines) {
        const line = raw.trim();
        if (!block) {
            const words = line.split(/\s+/);
            if ((words[0] === 'model' || words[0] === 'enum') && words[2] === '{') {
                block = { kind: words[0], name: words[1], lines: [] };
            }
            continue;
        }
        if (line === '}') {
            if (block.kind === 'enum') {
                enums.set(block.name, block.lines);
            }
            else {
                rawModels.push({ name: block.name, lines: block.lines });
            }
            block = null;
            continue;
        }
        if (!line || line.startsWith('//') || line.startsWith('@@'))
            continue;
        if (block.kind === 'enum') {
            block.lines.push(line.split(/\s+/)[0]);
        }
        else {
            block.lines.push(line);
        }
    }
    const models = new Map();
    for (const raw of rawModels) {
        const fields = [];
        for (const line of raw.lines) {
            const commentAt = line.indexOf('//');
            const body = commentAt >= 0 ? line.slice(0, commentAt) : line;
            const [name, typeText, ...rest] = body.trim().split(/\s+/);
            if (!name || !typeText)
                continue;
            const attributes = rest.join(' ');
            const list = typeText.endsWith('[]');
            const optional = typeText.endsWith('?');
            const type = typeText.replace(/(\[\]|\?)$/, '');
            const scalar = SCALARS.has(type) || enums.has(type);
            const defaultText = defaultOf(attributes);
            const varchar = attributes.indexOf('@db.VarChar(');
            fields.push({
                name,
                type,
                list,
                optional,
                hasDefault: defaultText !== undefined || attributes.includes('@updatedAt'),
                defaultText,
                scalar,
                maxLength: varchar >= 0
                    ? parseInt(attributes.slice(varchar + '@db.VarChar('.length), 10)
                    : undefined,
            });
        }
        models.set(raw.name, { name: raw.name, fields });
    }
    return { models, enums };
}
//# sourceMappingURL=prisma-schema.js.map