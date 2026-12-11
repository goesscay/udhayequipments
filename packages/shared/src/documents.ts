export const DOCUMENT_TYPES = [
  'REQUIREMENT',
  'LAYOUT',
  'MEASUREMENT',
  'SITE_PHOTO',
  'QUOTATION',
  'PURCHASE_ORDER',
  'BOQ',
  'SOFT_DRAWING',
  'CUSTOMER_APPROVAL',
  'CAD',
  'QC_REPORT',
  'DELIVERY_CHALLAN',
  'POD',
  'INSTALLATION_PHOTO',
  'HANDOVER_CERT',
  'SERVICE_PHOTO',
  'OTHER',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  REQUIREMENT: 'Requirement sheet',
  LAYOUT: 'Layout drawing',
  MEASUREMENT: 'Measurement sheet',
  SITE_PHOTO: 'Site photo',
  QUOTATION: 'Quotation',
  PURCHASE_ORDER: 'Purchase order / PO mail',
  BOQ: 'BOQ',
  SOFT_DRAWING: 'Soft drawing',
  CUSTOMER_APPROVAL: 'Customer approval',
  CAD: 'MEP layout / CAD drawing',
  QC_REPORT: 'QC report',
  DELIVERY_CHALLAN: 'Delivery challan',
  POD: 'Proof of delivery',
  INSTALLATION_PHOTO: 'Installation photo',
  HANDOVER_CERT: 'Handover certificate',
  SERVICE_PHOTO: 'Service photo',
  OTHER: 'Other',
};

export const ALLOWED_UPLOAD_EXTENSIONS = [
  '.pdf', '.jpg', '.jpeg', '.png', '.webp', '.heic',
  '.dwg', '.dxf', '.xlsx', '.xls', '.docx', '.doc', '.zip',
  '.mp4',
] as const;

/** Videos are allowed a bigger file than documents and photos. */
export const VIDEO_UPLOAD_EXTENSIONS = ['.mp4'] as const;

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024;

/** The size limit for a file with this extension (lower-case, with the dot). */
export function maxUploadBytesFor(ext: string): number {
  return (VIDEO_UPLOAD_EXTENSIONS as readonly string[]).includes(ext) ? MAX_VIDEO_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
}
