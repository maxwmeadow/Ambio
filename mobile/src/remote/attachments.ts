/**
 * Photos and files waiting to go with the next message. Each one uploads to
 * the computer as soon as it is picked (src/shared/remote/attachments.ts), so
 * a problem shows on its preview before the person sends; the message then
 * names the finished uploads by id.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { randomUUID } from 'expo-crypto'
import { File } from 'expo-file-system'
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import { attachmentProblem, base64Chunks, type AttachmentProgress } from '@shared/remote/attachments.ts'
import { useConnection } from './connection'

export interface DraftAttachment {
  /** The upload id: the computer knows the file by it. */
  id: string
  kind: 'image' | 'file'
  name: string
  /** Where the phone keeps it, for the preview. */
  uri: string
  size: number
  state: 'uploading' | 'ready' | 'failed'
  /** Share of the upload done, 0 to 1. */
  progress: number
  problem?: string
}

interface Picked { uri: string; name: string; type?: string; size?: number; kind: 'image' | 'file' }

const IMAGE_EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }

/** A picked photo's name, with the extension of what the picker handed over (an iPhone's HEIC comes back as JPEG). */
function photoName(asset: ImagePicker.ImagePickerAsset): string {
  const extension = asset.mimeType ? IMAGE_EXTENSION[asset.mimeType] : undefined
  const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).replace(':', '.')
  const base = asset.fileName?.replace(/\.[^.]+$/, '') || `Photo ${at}`
  return extension ? `${base}.${extension}` : asset.fileName || `${base}.jpg`
}

export type PickSource = 'library' | 'camera' | 'files'

/** The draft's attachments for one project; picking another project starts over. */
export function useDraftAttachments(workspaceId: string) {
  const { client } = useConnection()
  const [items, setItems] = useState<DraftAttachment[]>([])
  const [notice, setNotice] = useState('')
  const files = useRef(new Map<string, Picked>())
  const count = useRef(0)
  count.current = items.length

  const update = useCallback((id: string, patch: Partial<DraftAttachment>) => {
    setItems(current => current.map(item => (item.id === id ? { ...item, ...patch } : item)))
  }, [])

  const clear = useCallback(() => { files.current.clear(); setItems([]); setNotice('') }, [])
  useEffect(() => { clear() }, [workspaceId, clear])

  const upload = useCallback(async (id: string, picked: Picked) => {
    try {
      if (!client) throw new Error('Not connected to your computer.')
      const file = new File(picked.uri)
      const base64 = await file.base64()
      const size = picked.size ?? file.size
      const chunks = base64Chunks(base64)
      for (let index = 0; index < chunks.length; index++) {
        // Removed from the draft: stop sending it. The computer drops the unfinished part.
        if (!files.current.has(id)) return
        await client.request<AttachmentProgress>('attachment.put', {
          workspaceId, uploadId: id, name: picked.name, ...(picked.type ? { type: picked.type } : {}),
          size, index, count: chunks.length, data: chunks[index],
        })
        update(id, { progress: (index + 1) / chunks.length })
      }
      update(id, { state: 'ready', progress: 1 })
    } catch (failure) {
      update(id, { state: 'failed', problem: failure instanceof Error ? failure.message : String(failure) })
    }
  }, [client, workspaceId, update])

  const add = useCallback((picked: Picked[]) => {
    const added: DraftAttachment[] = []
    for (const item of picked) {
      const size = item.size ?? new File(item.uri).size
      const problem = attachmentProblem(size, count.current + added.length)
      if (problem) { setNotice(`${item.name}: ${problem}`); break }
      const id = randomUUID()
      files.current.set(id, { ...item, size })
      added.push({ id, kind: item.kind, name: item.name, uri: item.uri, size, state: 'uploading', progress: 0 })
    }
    if (!added.length) return
    setItems(current => [...current, ...added])
    for (const item of added) void upload(item.id, files.current.get(item.id)!)
  }, [upload])

  /** Opens the photo library, the camera or Files, and starts uploading what the person picks. */
  const pick = useCallback(async (source: PickSource) => {
    setNotice('')
    try {
      if (source === 'files') {
        const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
        if (result.canceled) return
        add(result.assets.map(asset => ({
          uri: asset.uri, name: asset.name, ...(asset.mimeType ? { type: asset.mimeType } : {}), ...(asset.size !== undefined ? { size: asset.size } : {}),
          kind: asset.mimeType && IMAGE_EXTENSION[asset.mimeType] ? 'image' as const : 'file' as const,
        })))
        return
      }
      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'], quality: 0.8,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      }
      if (source === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync()
        if (!permission.granted) { setNotice('Allow Ambio to use the camera in Settings to take a photo.'); return }
      }
      const result = source === 'camera'
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: Math.max(1, 10 - count.current), orderedSelection: true })
      if (result.canceled) return
      add(result.assets.map(asset => ({
        uri: asset.uri, name: photoName(asset), ...(asset.mimeType ? { type: asset.mimeType } : {}),
        ...(asset.fileSize !== undefined ? { size: asset.fileSize } : {}), kind: 'image' as const,
      })))
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : String(failure))
    }
  }, [add])

  /** A photo taken in Ambio's own camera sheet. */
  const addPhoto = useCallback((uri: string) => {
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).replace(':', '.')
    add([{ uri, name: `Photo ${at}.jpg`, type: 'image/jpeg', kind: 'image' }])
  }, [add])

  /** An image already in the conversation, from its copy on this phone. */
  const addImage = useCallback((image: { uri: string; name: string; type?: string }) => add([{ ...image, kind: 'image' }]), [add])

  const remove = useCallback((id: string) => {
    files.current.delete(id)
    setItems(current => current.filter(item => item.id !== id))
  }, [])

  /** Uploads a failed attachment again, under a new id: the computer dropped the old one. */
  const retry = useCallback((id: string) => {
    const picked = files.current.get(id)
    if (!picked) return
    files.current.delete(id)
    setItems(current => current.filter(item => item.id !== id))
    // Its place is free again before the next render counts it.
    count.current -= 1
    add([picked])
  }, [add])

  const uploading = items.some(item => item.state === 'uploading')
  const failed = items.some(item => item.state === 'failed')
  const ready = items.filter(item => item.state === 'ready').map(item => item.id)
  return { items, notice, pick, addPhoto, addImage, remove, retry, clear, uploading, failed, ready }
}

export type DraftAttachments = ReturnType<typeof useDraftAttachments>
