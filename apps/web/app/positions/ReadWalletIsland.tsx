'use client'
import { useConnectModal } from '@rainbow-me/rainbowkit'
import { useEffect, useRef } from 'react'
import { useAccount } from 'wagmi'
import { WalletProvider } from '../_components/wallet/WalletProvider'

/**
 * "Read my wallet, read only": loaded only when pressed, so the wallet stack never weighs on a page that only reads.
 * It asks the wallet for its address (opening the connect sheet if none is connected) and hands it back. Nothing is
 * signed and no permission beyond the address is asked for.
 */
function Ask({ onAddress, onCancel }: { onAddress: (a: string) => void; onCancel: () => void }) {
  const { address, status } = useAccount()
  const { openConnectModal, connectModalOpen } = useConnectModal()
  const opened = useRef(false)
  const seenOpen = useRef(false)
  useEffect(() => {
    if (address) { onAddress(address); return }
    if (status === 'connecting' || status === 'reconnecting') return
    if (!opened.current && openConnectModal) { opened.current = true; openConnectModal() }
  }, [address, status, openConnectModal, onAddress])
  // Closed without connecting: hand back, so the button works again.
  useEffect(() => {
    if (connectModalOpen) { seenOpen.current = true; return }
    if (seenOpen.current && !address) onCancel()
  }, [connectModalOpen, address, onCancel])
  return null
}

export default function ReadWalletIsland(props: { onAddress: (a: string) => void; onCancel: () => void }) {
  return <WalletProvider><Ask {...props} /></WalletProvider>
}
