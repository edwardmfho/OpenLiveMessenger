import { create } from 'zustand'
import type { Status } from '../shared/protocol'

type AccountState = { status: Status; setStatus: (status: Status) => void }

export const useAccount = create<AccountState>(set => ({
  status: { kind: 'connecting' },
  setStatus: status => set({ status })
}))
