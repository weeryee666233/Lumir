import type { AssembledDocument } from '@lumir/core/domain/assemble';
import type { Card } from '@lumir/core/domain/types';
import { buildAssembledDocxBlob, buildCardDocxBlob } from '@lumir/views/docxBuilder';
import { downloadFile, fileNameFor } from '@/lib/share';

export { buildAssembledDocxBlob, buildCardDocxBlob };

export async function exportAssembledToDocx(assembled: AssembledDocument): Promise<void> {
  const blob = await buildAssembledDocxBlob(assembled);
  downloadFile(blob, fileNameFor(assembled.title, 'docx', 'lumir-article'));
}

export async function exportCardToDocx(card: Card): Promise<void> {
  const { blob, title } = await buildCardDocxBlob(card);
  downloadFile(blob, fileNameFor(title, 'docx', 'lumir-card'));
}
