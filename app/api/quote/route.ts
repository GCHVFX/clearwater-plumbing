import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { SERVICE_TYPES, LOCATIONS, URGENCY_LEVELS } from '@/types/quote';

// Quote submissions are emailed to the business via Resend.
// This site must never hold a TradePulse or Supabase credential.

const MAX_PHOTOS = 5;
// Vercel Functions reject request bodies over 4.5 MB (413, before this code
// runs). 4 MB of photos leaves headroom for multipart boundaries and the text
// fields. Resend's own limit (40 MB per email after base64) is far higher.
const MAX_TOTAL_SIZE = 4 * 1024 * 1024;
const MAX_FILE_SIZE = MAX_TOTAL_SIZE;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 15000;

const GENERIC_ERROR = 'Something went wrong. Please try again or call us directly.';

export async function POST(request: NextRequest) {
  try {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json(
        { error: 'Request must be multipart form data' },
        { status: 400 }
      );
    }

    const honeypot = formData.get('honeypot') as string | null;
    if (honeypot) {
      return NextResponse.json({
        success: true,
        message: 'Quote request received.',
        requestId: randomUUID(),
        photosReceived: 0,
      });
    }

    const name = formData.get('name') as string | null;
    const email = formData.get('email') as string | null;
    const phone = formData.get('phone') as string | null;
    const address = formData.get('address') as string | null;
    const serviceType = formData.get('serviceType') as string | null;
    const location = formData.get('location') as string | null;
    const urgency = formData.get('urgency') as string | null;
    const description = formData.get('description') as string | null;
    const photos = formData.getAll('photos') as File[];

    if (!name?.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 });
    }
    if (!description?.trim() || description.trim().length < 10) {
      return NextResponse.json(
        { error: 'Please describe the job in at least 10 characters' },
        { status: 400 }
      );
    }

    const phoneDigits = phone ? phone.replace(/\D/g, '') : '';
    const emailTrimmed = email ? email.trim() : '';
    const hasValidPhone = phoneDigits.length >= 10;
    const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed);

    if (phone && !hasValidPhone) {
      return NextResponse.json(
        { error: 'Please enter a valid 10-digit phone number' },
        { status: 400 }
      );
    }
    if (emailTrimmed && !hasValidEmail) {
      return NextResponse.json(
        { error: 'Please enter a valid email address' },
        { status: 400 }
      );
    }
    if (!hasValidPhone && !hasValidEmail) {
      return NextResponse.json(
        { error: 'Please enter a phone number or email so we can contact you' },
        { status: 400 }
      );
    }

    const validPhotos = photos.filter((f) => f.size > 0);

    if (validPhotos.length > MAX_PHOTOS) {
      return NextResponse.json(
        { error: `Maximum ${MAX_PHOTOS} photos allowed` },
        { status: 400 }
      );
    }

    let totalSize = 0;
    for (const photo of validPhotos) {
      if (!ALLOWED_TYPES.includes(photo.type)) {
        return NextResponse.json(
          { error: `File type "${photo.type}" is not allowed. Upload JPEG, PNG, WebP, or GIF images.` },
          { status: 400 }
        );
      }
      if (photo.size > MAX_FILE_SIZE) {
        return NextResponse.json(
          { error: `A photo exceeds the ${toMb(MAX_FILE_SIZE)} MB size limit.` },
          { status: 400 }
        );
      }
      totalSize += photo.size;
    }
    if (totalSize > MAX_TOTAL_SIZE) {
      return NextResponse.json(
        { error: `Total upload size exceeds the ${toMb(MAX_TOTAL_SIZE)} MB limit.` },
        { status: 400 }
      );
    }

    const apiKey = process.env.RESEND_API_KEY;
    const notifyEmail = process.env.QUOTE_NOTIFY_EMAIL;
    const fromEmail = process.env.QUOTE_FROM_EMAIL;
    if (!apiKey || !notifyEmail || !fromEmail) {
      const missing = [
        !apiKey && 'RESEND_API_KEY',
        !notifyEmail && 'QUOTE_NOTIFY_EMAIL',
        !fromEmail && 'QUOTE_FROM_EMAIL',
      ].filter(Boolean).join(', ');
      console.error(`[quote] Email not configured. Missing env: ${missing}`);
      return NextResponse.json({ error: GENERIC_ERROR }, { status: 500 });
    }

    const requestId = randomUUID();

    const fields: QuoteFields = {
      name: name.trim(),
      phone: phoneDigits,
      email: hasValidEmail ? emailTrimmed : '',
      address: address?.trim() || '',
      serviceType: labelFor(SERVICE_TYPES, serviceType),
      location: labelFor(LOCATIONS, location),
      urgency: labelFor(URGENCY_LEVELS, urgency),
      description: description.trim(),
      photoCount: validPhotos.length,
      requestId,
    };

    const attachments = await Promise.all(
      validPhotos.map(async (photo, i) => ({
        filename: attachmentName(photo, i),
        content: Buffer.from(await photo.arrayBuffer()).toString('base64'),
      }))
    );

    const payload: Record<string, unknown> = {
      from: fromEmail,
      to: [notifyEmail],
      subject: buildSubject(fields),
      text: buildText(fields),
      html: buildHtml(fields),
    };
    // Customer address goes in Reply-To only, never From. Skip it if it holds
    // characters that could be read as a list or display name.
    if (fields.email && /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/.test(fields.email)) {
      payload.reply_to = [fields.email];
    }
    if (attachments.length > 0) {
      payload.attachments = attachments;
    }

    let resendResponse: Response;
    try {
      resendResponse = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.name : 'Unknown';
      console.error(`[quote] Resend request failed: ${reason} (requestId ${requestId})`);
      return NextResponse.json(
        { error: 'We couldn\'t send your request. Please try again or call us directly.' },
        { status: 500 }
      );
    }

    const resendBody = (await resendResponse.json().catch(() => null)) as
      | { id?: string; name?: string }
      | null;

    // Success only when Resend accepted the email and returned its id.
    if (!resendResponse.ok || !resendBody?.id) {
      // Log status and error type only: Resend messages can echo addresses.
      console.error(
        `[quote] Resend rejected email: status ${resendResponse.status}, ` +
        `type ${resendBody?.name ?? 'unknown'} (requestId ${requestId})`
      );
      return NextResponse.json(
        { error: 'We couldn\'t send your request. Please try again or call us directly.' },
        { status: 500 }
      );
    }

    console.log(
      `[quote] Sent: requestId ${requestId}, photos ${validPhotos.length}`
    );

    return NextResponse.json({
      success: true,
      message: 'Quote request received. We will contact you within 2 hours.',
      requestId,
      photosReceived: validPhotos.length,
    });
  } catch (error) {
    console.error('[quote] Unexpected error:', error instanceof Error ? error.name : 'Unknown');
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 500 });
  }
}

interface QuoteFields {
  name: string;
  phone: string;
  email: string;
  address: string;
  serviceType: string;
  location: string;
  urgency: string;
  description: string;
  photoCount: number;
  requestId: string;
}

function toMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

function labelFor(
  options: ReadonlyArray<{ id: string; label: string }>,
  value: string | null
): string {
  if (!value) return 'Not specified';
  return options.find((o) => o.id === value)?.label ?? value.slice(0, 50);
}

function formatPhone(digits: string): string {
  if (!digits) return '';
  const d = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (d.length !== 10) return digits;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

function attachmentName(photo: File, index: number): string {
  const ext = photo.type.split('/')[1]?.replace('jpeg', 'jpg') || 'img';
  return `photo-${index + 1}.${ext}`;
}

function singleLine(value: string, max: number): string {
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
}

function buildSubject(f: QuoteFields): string {
  const urgent = f.urgency === 'Emergency' ? 'URGENT: ' : '';
  return singleLine(`${urgent}Quote request: ${f.serviceType}, ${f.name}`, 150);
}

function buildText(f: QuoteFields): string {
  return [
    `New quote request (${f.requestId})`,
    '',
    `Name: ${f.name}`,
    `Phone: ${formatPhone(f.phone) || 'Not given'}`,
    `Email: ${f.email || 'Not given'}`,
    `Address: ${f.address || 'Not given'}`,
    '',
    `Service: ${f.serviceType}`,
    `Location: ${f.location}`,
    `Urgency: ${f.urgency}`,
    `Photos: ${f.photoCount} attached`,
    '',
    'Description:',
    f.description,
  ].join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHtml(f: QuoteFields): string {
  const row = (label: string, value: string) =>
    `<p style="margin:0 0 12px;font-size:16px;line-height:1.4;">` +
    `<span style="display:block;font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">${label}</span>` +
    `${value}</p>`;

  const phoneHtml = f.phone
    ? `<a href="tel:${escapeHtml(f.phone)}" style="color:#2E86C1;">${escapeHtml(formatPhone(f.phone))}</a>`
    : 'Not given';
  const emailHtml = f.email
    ? `<a href="mailto:${escapeHtml(f.email)}" style="color:#2E86C1;">${escapeHtml(f.email)}</a>`
    : 'Not given';

  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;color:#1e293b;max-width:560px;margin:0 auto;padding:16px;">',
    `<h1 style="font-size:20px;color:#1B3A5C;margin:0 0 16px;">New quote request</h1>`,
    row('Name', escapeHtml(f.name)),
    row('Phone', phoneHtml),
    row('Email', emailHtml),
    row('Address', escapeHtml(f.address) || 'Not given'),
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;">',
    row('Service', escapeHtml(f.serviceType)),
    row('Location', escapeHtml(f.location)),
    row('Urgency', escapeHtml(f.urgency)),
    row('Photos', `${f.photoCount} attached`),
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;">',
    row('Description', `<span style="white-space:pre-wrap;">${escapeHtml(f.description)}</span>`),
    `<p style="margin:24px 0 0;font-size:12px;color:#94a3b8;">Request ID: ${f.requestId}</p>`,
    '</div>',
  ].join('\n');
}
