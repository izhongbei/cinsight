import test from 'node:test'
import assert from 'node:assert/strict'

import { createSymbolTable } from '../src/core/symbol-table'
import { compareStrings } from '../src/core/symbol-order'
import { SNAPSHOT_VERSION, type FileRecord, type SymbolEntry, type SymbolKind } from '../src/shared/types'

/**
 * 新实现用索引数组 + 相同比较键排序（末尾以原索引兜底，等价稳定排序）。
 * 这里按 0.9.8 的旧实现（map 成对象后 sort）独立算一遍期望顺序，验证两者逐项一致。
 */
test('createSymbolTable ordering matches the old object-sort implementation (stable ties)', () => {
  const namePool = Array.from({ length: 150 }, (_, index) => `name_${index.toString(36)}`)
  const filePool = Array.from({ length: 40 }, (_, index) => `src/dir${index % 5}/file${index}.c`)
  const kinds: SymbolKind[] = [
    'function',
    'declaration',
    'macro',
    'struct',
    'union',
    'enum',
    'typedef',
    'member',
    'enumConstant',
    'variable',
  ]
  let seed = 0x12345678
  const rand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  const files: FileRecord[] = filePool.map((path) => ({ path, mtimeMs: 1, size: 1 }))
  const entries: SymbolEntry[] = []
  // 大量同名同文件同行的条目，专门覆盖稳定排序（相等比较键）与多名字/多文件混合场景。
  for (let index = 0; index < 4000; index++) {
    const name = namePool[rand() % namePool.length]!
    const file = filePool[rand() % filePool.length]!
    const line = rand() % 20
    const column = rand() % 4
    entries.push({
      name,
      kind: kinds[rand() % kinds.length]!,
      file,
      line,
      endLine: line + (rand() % 3),
      column,
      condition: rand() % 5 === 0 ? 'CONFIG_X' : undefined,
      parent: rand() % 5 === 0 ? 'parent_type' : undefined,
    })
  }

  // 旧实现参照：nameId / fileIndex 按字符串表索引，sort 稳定。
  const sortedFiles = [...files].sort((a, b) => compareStrings(a.path, b.path))
  const fileIndexByPath = new Map(sortedFiles.map((file, index) => [file.path, index]))
  const sortedNames = Array.from(new Set(entries.map((entry) => entry.name))).sort(compareStrings)
  const nameIdByName = new Map(sortedNames.map((name, index) => [name, index]))
  const expected = entries
    .map((entry) => ({
      entry,
      nameId: nameIdByName.get(entry.name) ?? 0,
      fileIndex: fileIndexByPath.get(entry.file) ?? 0,
    }))
    .sort(
      (a, b) =>
        a.nameId - b.nameId ||
        a.fileIndex - b.fileIndex ||
        a.entry.line - b.entry.line ||
        a.entry.column - b.entry.column ||
        a.entry.endLine - b.entry.endLine,
    )

  const table = createSymbolTable(['.'], files, entries, 1, SNAPSHOT_VERSION)
  assert.equal(table.entryCount, entries.length)
  for (let index = 0; index < expected.length; index++) {
    const actual = table.entryAt(index)
    const want = expected[index]!.entry
    assert.equal(actual.name, want.name, `name at ${index}`)
    assert.equal(actual.file, want.file, `file at ${index}`)
    assert.equal(actual.line, want.line, `line at ${index}`)
    assert.equal(actual.column, want.column, `column at ${index}`)
    assert.equal(actual.endLine, want.endLine, `endLine at ${index}`)
    assert.equal(actual.kind, want.kind, `kind at ${index}`)
    assert.equal(actual.condition, want.condition, `condition at ${index}`)
    assert.equal(actual.parent, want.parent, `parent at ${index}`)
  }

  // 字符串表 / 名字索引仍按旧规则升序去重。
  const names: string[] = []
  table.forEachName((name) => names.push(name))
  assert.deepEqual(names, sortedNames)
})
