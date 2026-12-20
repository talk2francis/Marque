'use client'
import { useEffect, useState } from 'react'
import { ADDRESS_EVENT, questAddress } from '../_components/campaign/store'
import { BothSides } from './BothSides'
import { boardModel, shortAddress, type BoardExtras, type BoardQuest } from './both-sides-model'
import s from './both-sides.module.css'

interface BoardInput { q: BoardQuest; readAt: string; extras: BoardExtras }

/**
 * /quest without an address: the board for the last wallet this browser checked, read from /quest/{address}/board
 * (the same read-only inputs the address page renders on the server). With none, nothing: the hero is followed by
 * "The other side, today".
 */
export function QuestHome() {
  const [address, setAddress] = useState<string | null>(null)
  const [input, setInput] = useState<BoardInput | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setAddress(questAddress())
    const on = () => setAddress(questAddress())
    window.addEventListener(ADDRESS_EVENT, on)
    return () => window.removeEventListener(ADDRESS_EVENT, on)
  }, [])
  useEffect(() => {
    if (!address) return
    let live = true
    setFailed(false)
    setInput(null)
    fetch(`/quest/${address}/board`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: BoardInput) => { if (live) setInput(j) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [address])
  if (!address) return null
  if (failed) return <div className={s.wrap}><p className={s.state} role="status">The record for {shortAddress(address)} could not be read from chain just now. Try again in a minute.</p></div>
  if (!input) return <div className={s.wrap}><p className={s.state} role="status">Reading {shortAddress(address)} from BSC mainnet and testnet.</p></div>
  return <div className={s.wrap}><BothSides m={boardModel(input.q, input.extras, { readAt: input.readAt })} switchAction={`/quest/${input.q.address}`} /></div>
}
