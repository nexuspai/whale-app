import { conditionIdSchema, isValidEventSlug } from '@whale/contracts'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { log } from '../log'

/** What is needed to issue a link again: the id of the market and the event slug Polymarket gave for it. */
export interface IssuedLink {
  conditionId: string
  eventSlug: string
  title: string
}

export interface LinkStore {
  /** The links saved earlier. Anything that is not a well-formed entry is left out. */
  load(): IssuedLink[]
  /** Saves a newly issued link. Never throws: a link that cannot be saved still works for this run. */
  save(link: IssuedLink): void
}

// Strict and bounded, so a file that was edited by hand or by something else can only ever
// yield entries that the registry can turn back into a Whale-built link, or nothing at all.
const issuedLinkSchema = z
  .object({
    conditionId: conditionIdSchema,
    eventSlug: z.string().min(1).max(200).refine(isValidEventSlug),
    title: z.string().min(1).max(1000)
  })
  .strict()

const MAX_SAVED_LINKS = 2000

const fileSchema = z.object({ links: z.array(z.unknown()).max(MAX_SAVED_LINKS) }).strict()

/**
 * The links issued so far, in one small JSON file next to core's other data. It exists so a
 * link card in a restored conversation still opens after a restart. It holds no URL: the
 * registry builds every URL again from the event slug, so the file cannot introduce a host.
 */
export function createLinkStore(file: string | null): LinkStore {
  let links: IssuedLink[] = []
  if (file) {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
      if (parsed.success) {
        links = parsed.data.links.flatMap((entry) => {
          const link = issuedLinkSchema.safeParse(entry)
          return link.success ? [link.data] : []
        })
      } else {
        log.warn('links', 'ignoring a links file that does not match the schema')
      }
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      if (!missing) {
        log.warn('links', 'ignoring an unreadable links file', { error: String(error) })
      }
    }
  }

  return {
    load: () => links.map((link) => ({ ...link })),
    save(link) {
      links = [...links, link]
      if (links.length > MAX_SAVED_LINKS) {
        links = links.slice(-MAX_SAVED_LINKS)
      }
      if (!file) {
        return
      }
      try {
        mkdirSync(dirname(file), { recursive: true })
        const temporary = `${file}.${process.pid}.tmp`
        writeFileSync(temporary, `${JSON.stringify({ links }, null, 2)}\n`, { mode: 0o600 })
        renameSync(temporary, file)
      } catch (error) {
        log.error('links', 'could not save a link', { error: String(error) })
      }
    }
  }
}
