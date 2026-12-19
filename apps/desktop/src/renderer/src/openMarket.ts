import { api } from './api'

/**
 * Leaves the app for a market: asks core for its link card, which core puts in the journal,
 * and then opens that card by its id. It is the same path a card in the conversation takes.
 * The URL is built inside core and never reaches the renderer.
 */
export async function openMarket(conditionId: string): Promise<void> {
  const { link } = await api.call('market.showLink', { conditionId })
  await api.openLink(link.linkId)
}
