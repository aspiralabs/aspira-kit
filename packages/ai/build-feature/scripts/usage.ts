// Record one Agent notification's numbers for a build-feature step or fix subagent (KIT-93), as
// `build-feature.sh usage` runs it:
//   usage.ts --file <stage.agentUsage.file> --run <runId> --nonce <nonce> [--tokens N] [--tool-uses N] [--duration-ms N] [--model M] [--interim]
// The values are the notification's <usage> block, copied verbatim (total_tokens, tool_uses, duration_ms);
// one it does not give is left out and recorded as null, never estimated. --interim: the subagent is still
// waiting on its own background work; a later final notification replaces it, and it never replaces a final
// one. Prints one JSON line and exits 0 either way: telemetry never holds or stops the run (OBS-002).

import { parseArgs } from 'node:util'
import { writeSideUsage } from '#build-feature/usage-side.ts'

/** A notification's number as written (`12,345` included), or null when it is absent, a placeholder or not a count. */
function countOf(value: string | undefined): number | null {
  if (value === undefined) return null
  const text = value.replace(/[,_\s]/g, '')
  return /^\d+$/.test(text) ? Number(text) : null
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<{ written: boolean; reason?: string }> {
  const { values } = parseArgs({
    args: argv,
    options: {
      file: { type: 'string' },
      run: { type: 'string' },
      nonce: { type: 'string' },
      tokens: { type: 'string' },
      'tool-uses': { type: 'string' },
      'duration-ms': { type: 'string' },
      model: { type: 'string' },
      interim: { type: 'boolean', default: false },
    },
  })
  if (values.file === undefined || values.run === undefined || values.nonce === undefined) return { written: false, reason: 'usage: build-feature.sh usage --file <stage.agentUsage.file> --run <runId> --nonce <nonce> [--tokens N] [--tool-uses N] [--duration-ms N] [--model M] [--interim]' }
  return writeSideUsage(values.file, {
    runId: values.run,
    nonce: values.nonce,
    final: !values.interim,
    writtenAt: process.env.BUILD_FEATURE_NOW !== undefined && process.env.BUILD_FEATURE_NOW !== '' ? process.env.BUILD_FEATURE_NOW : new Date().toISOString(),
    tokens: countOf(values.tokens),
    wallMs: countOf(values['duration-ms']),
    toolUses: countOf(values['tool-uses']),
    model: values.model === undefined || values.model.trim() === '' ? null : values.model.trim(),
  })
}

try {
  process.stdout.write(`${JSON.stringify(await main())}\n`)
} catch (error) {
  process.stdout.write(`${JSON.stringify({ written: false, reason: error instanceof Error ? error.message : String(error) })}\n`)
}
