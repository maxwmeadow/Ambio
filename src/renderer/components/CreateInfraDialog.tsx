import { useDrawerStore } from '../store/drawerStore'
import { useGraphStore } from '../store/graphStore'
import type { DbInfraNode, InfraService } from '../../shared/types'
import { InfraPickerDialog } from './InfraPickerDialog'
import { archdApi } from '../archdEndpoint.ts'

interface CreateInfraDialogProps {
  isOpen: boolean
  onClose: () => void
}

/**
 * Creation adapter for the shared infrastructure catalog. This component owns
 * only the create-node API call; all infrastructure browsing UI and behavior
 * lives in InfraPickerDialog.
 */
export function CreateInfraDialog({ isOpen, onClose }: CreateInfraDialogProps) {
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')

  if (!isOpen) return null

  const createInfra = async (service: InfraService, name: string) => {
    const response = await fetch(`${archdApi()}/api/infra`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId,
        service: service.id,
        name,
        createdBy: 'user',
      }),
    })
    if (!response.ok) throw new Error(await response.text())
    const created = await response.json() as DbInfraNode
    const store = useGraphStore.getState()
    store.applyDbPatch({ type: 'infra:upserted', payload: created })
    useDrawerStore.getState().setMap('infra')
    store.setSelectedInfra(created.id)
    store.setInspectedNode(created.id)
  }

  return (
    <InfraPickerDialog
      mode="create"
      onCreate={createInfra}
      onClose={onClose}
    />
  )
}
