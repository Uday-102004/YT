import nodemailer from 'nodemailer';
import { config } from '../config.js';

export function isSmtpConfigured(): boolean {
  return Boolean(config.smtpHost && config.smtpUser && config.smtpPass);
}

export async function sendPasswordResetPasscode(params: {
  toEmail: string;
  userName: string;
  passcode: string;
}): Promise<{ deliveredBy: 'email' | 'console' }> {
  const { toEmail, userName, passcode } = params;

  if (!isSmtpConfigured()) {
    console.log(
      `\n[AUTH] Password reset passcode for ${toEmail}: ${passcode} (expires in 10 minutes)\n`
    );
    return { deliveredBy: 'console' };
  }

  const transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass,
    },
  });

  const fromAddress = config.smtpFrom || config.smtpUser;

  await transporter.sendMail({
    from: fromAddress,
    to: toEmail,
    subject: 'Your AI Viral Shorts Password Reset Passcode',
    text: `Hi ${userName},\n\nYour 6-digit password reset passcode is: ${passcode}\n\nThis passcode expires in 10 minutes. If you did not request a password reset, you can ignore this email.`,
    html: `
      <div style="font-family: Inter, Arial, sans-serif; background:#08080D; color:#F8FAFC; padding:32px; border-radius:16px;">
        <h2 style="margin:0 0 12px; color:#FFFFFF;">Password Reset Passcode</h2>
        <p style="margin:0 0 20px; color:#CBD5E1; font-size:14px;">
          Hi ${userName}, use the 6-digit passcode below to reset your password for <strong>AI Viral Shorts</strong>:
        </p>
        <div style="display:inline-block; padding:14px 24px; background:#11121D; border:1px solid #8B5CF6; border-radius:12px; font-size:28px; font-weight:700; letter-spacing:8px; color:#FFFFFF;">
          ${passcode}
        </div>
        <p style="margin:20px 0 0; color:#94A3B8; font-size:12px;">
          This passcode expires in 10 minutes. If you didn't request this, ignore this email.
        </p>
      </div>
    `,
  });

  return { deliveredBy: 'email' };
}
