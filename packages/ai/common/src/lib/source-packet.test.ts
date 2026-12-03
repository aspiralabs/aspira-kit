import { describe, expect, it } from 'vitest'
import { directTests, sourceFocus, sourcePacket, sourcePacketIndex } from './repository.ts'
import { packetWithoutMap, renderPacket } from './packet.ts'

const body = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')

describe('sourcePacket (NOM-79 speed)', () => {
  const files = new Map([
    ['src/nav.tsx', body(400)],
    ['src/nav.test.tsx', body(20)],
    ['src/__tests__/nav.spec.ts', body(10)],
    ['src/small.ts', body(30)],
    ['src/auth.config.ts', body(300)],
  ])

  it('finds the direct tests beside a file and in __tests__', () => {
    expect(directTests('src/nav.tsx', files.keys())).toEqual(['src/__tests__/nav.spec.ts', 'src/nav.test.tsx'])
    expect(directTests('src/nav.test.tsx', files.keys())).toEqual([])
  })

  it('inlines a long touched file only in windows around the cited lines, short files whole, and names the rest', () => {
    const packet = sourcePacket('Change `src/nav.tsx:200` and `src/small.ts`.', files, { focus: ['src/nav.tsx', 'src/small.ts'], facts: ['the label is set at src/nav.tsx:300-302'], window: 5 })
    expect(packet).toContain('SOURCE src/nav.tsx (400 lines; windows 195-205, 295-307 around the cited lines')
    expect(packet).toContain('200: line 200')
    expect(packet).not.toContain('100: line 100')
    expect(packet).toContain('SOURCE src/small.ts (30 lines)\n1: line 1')
    expect(packet).toContain('SOURCE src/nav.test.tsx (20 lines)')
    // schema/auth policy is always selected, but only named.
    expect(packet).not.toContain('SOURCE src/auth.config.ts')
    expect(packet).toContain('- src/auth.config.ts (300 lines)')
  })

  it('shows the head of a long file nothing cites, and moves files past the budget to a by-name list', () => {
    const packet = sourcePacket('', files, { focus: ['src/nav.tsx', 'src/auth.config.ts'], budgetBytes: 1200 })
    expect(packet).toContain('lines 1-60 shown, nothing cites a line in it')
    expect(packet).toContain('TOUCHED FILES OVER THE BUDGET')
    expect(packet).toContain('- src/auth.config.ts (300 lines; over the source budget)')
  })

  it('falls back to the spec\'s full-path references without a touch list, and limits an explorer to its area', () => {
    expect(sourceFocus('See `src/small.ts`.', files)).toEqual(['src/small.ts'])
    expect(sourceFocus('', files, { focus: ['src/nav.tsx', 'src/small.ts'], within: ['src/__tests__'] })).toEqual([])
    expect(sourcePacketIndex('See `src/small.ts`.', files)).toContain('- src/small.ts (30 lines, inlined)')
  })
})

describe('packetWithoutMap (NOM-79 speed)', () => {
  it('keeps the project facts and ticket files, and names the packet file instead of listing every path', () => {
    const packet = renderPacket({ files: ['a.ts', 'b/c.ts'], aspira: { app: 'web', gates: [{ command: 'pnpm test' }] }, ticketFiles: [{ name: 'spec', path: '/t/spec.md', bytes: 10 }] })
    const cut = packetWithoutMap(packet, '/run/packet.md')
    expect(cut).toContain('- gates: pnpm test')
    expect(cut).toContain('- spec: /t/spec.md (10 bytes)')
    expect(cut).toContain('2 tracked paths, listed in /run/packet.md')
    expect(cut).not.toContain('- b/c.ts')
    expect(packetWithoutMap('no map here', '/x')).toBe('no map here')
  })
})
