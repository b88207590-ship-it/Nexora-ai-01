import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, it } from 'node:test';
import {
  analyzeFileBuffer,
  compareDocuments,
  searchFileContent,
  suggestFileOrganization,
} from './fileIntelligence.ts';
import { NexoraOsOrchestrator, selectInternalRoles } from './orchestrator.ts';
import {
  SecurityGuardian,
  inspectFileSecurity,
  inspectUrlSecurity,
} from './securityGuardian.ts';
import { WorkflowAutomationEngine } from './workflowEngine.ts';
import { PermanentBrainEngine } from '../brain/brainEngine.ts';
import type { MultiBrainRouter } from '../ai/router.ts';

function buildMinimalZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const rawBuf = Buffer.from(e.content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localParts.push(local, compBuf);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-os-test-'));
}

describe('NEXORA Personal AI OS — Core Backend Systems', () => {
  it('routes all 10 specialist backend roles internally and never leaks role or provider names', async () => {
    const roles = selectInternalRoles({
      goal: 'Research five AI tools, analyze this PDF report, inspect image diagram, debug TypeScript API, open app on Windows, and automate workflow',
      hasFile: true,
      hasImage: true,
    });
    assert.equal(roles.length, 10);

    const dir = makeTempDir();
    try {
      const brain = new PermanentBrainEngine(dir);
      brain.saveProject('u1', {
        title: 'AI Tools Study',
        summary: 'Comparing research assistants',
        nextSteps: ['Draft final report'],
      });
      const security = new SecurityGuardian(dir);
      const workflows = new WorkflowAutomationEngine({
        baseDir: dir,
        executor: async () => ({ ok: true, output: 'done' }),
      });

      const fakeRouter = {
        routeChatStream: async (_req: unknown, cb: { onDelta: (t: string) => void }) => {
          cb.onDelta('Using Claude and the Research Agent: five AI tools compared cleanly.');
          return { ok: true, providerId: 'claude', model: 'mock', attempted: ['claude'], failedOver: false };
        },
      } as unknown as MultiBrainRouter;

      const orchestrator = new NexoraOsOrchestrator({
        router: fakeRouter,
        brain,
        security,
        workflows,
        listAgentTasks: () => [],
        getCompanionSummary: () => ({
          chromeExtension: 'disconnected',
          windowsAgent: 'disconnected',
          androidAgent: 'disconnected',
        }),
        searchFn: async () => [
          {
            title: 'AI Tools Benchmark',
            url: 'https://example.org/tools',
            snippet: 'Five AI tools compared cleanly for productivity and coding.',
          },
        ],
        baseDir: dir,
      });

      const view = await orchestrator.executeMission({
        ownerKey: 'u1',
        goal: 'Research five AI tools and prepare a report',
      });

      assert.equal(view.status, 'completed');
      const serialized = JSON.stringify(view);
      assert.equal(/Research Agent|Planning Agent|Security Agent|Claude|OpenAI|Gemini/i.test(serialized), false);
      assert.equal(view.citations.length, 1);
      assert.equal(view.progressPercent, 100);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks unsafe URLs, executables, and enforces confirmation gates for sensitive actions', async () => {
    assert.equal(inspectUrlSecurity('http://127.0.0.1:3000').safe, false);
    assert.equal(inspectUrlSecurity('http://169.254.169.254/latest').safe, false);
    assert.equal(inspectUrlSecurity('javascript:alert(1)').safe, false);
    assert.equal(inspectUrlSecurity('https://example.org/docs').safe, true);

    assert.equal(
      inspectFileSecurity({ fileName: 'invoice.pdf.exe', bytes: Buffer.from('MZ\x90\x00test') }).safe,
      false,
    );
    assert.equal(
      inspectFileSecurity({ fileName: 'script.sh', bytes: Buffer.from('#!/bin/sh\necho hi') }).safe,
      false,
    );

    const dir = makeTempDir();
    try {
      const security = new SecurityGuardian(dir);
      const paymentCheck = security.validateAction('u1', { action: 'Pay ₹5000 via UPI now' });
      assert.equal(paymentCheck.decision, 'require_confirmation');
      assert.equal(paymentCheck.category, 'spend_money');

      const wipeCheck = security.validateAction('u1', { action: 'rm -rf / everything' });
      assert.equal(wipeCheck.decision, 'block');
      assert.equal(wipeCheck.riskLevel, 'critical');

      // Payments must always stay confirmation-gated even if caller tries to disable it
      const policy = security.updatePolicy('u1', { requireConfirmPayment: false });
      assert.equal(policy.requireConfirmPayment, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses TXT, CSV, DOCX, XLSX, PDF, compares documents, searches, and organizes files', () => {
    const csv = analyzeFileBuffer({
      fileName: 'sales.csv',
      bytes: Buffer.from('Tool,Price\nAlpha,$10\nBeta,$20\n'),
    });
    assert.equal(csv.detectedType, 'csv');
    assert.equal(csv.csvStats?.rowCount, 2);
    assert.deepEqual(csv.csvStats?.columns, ['Tool', 'Price']);

    const docxZip = buildMinimalZip([
      {
        name: 'word/document.xml',
        content: '<w:document><w:body><w:p><w:r><w:t>Hello NEXORA contract ₹12000 due 2026-12-30 contact a@b.com</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const docx = analyzeFileBuffer({ fileName: 'contract.docx', bytes: docxZip });
    assert.equal(docx.detectedType, 'docx');
    assert.match(docx.extractedTextPreview, /Hello NEXORA contract/);
    assert.deepEqual(docx.structuredInfo.emails, ['a@b.com']);
    assert.deepEqual(docx.structuredInfo.dates, ['2026-12-30']);

    const xlsxZip = buildMinimalZip([
      { name: 'xl/sharedStrings.xml', content: '<sst><si><t>Name</t></si><si><t>Score</t></si></sst>' },
      {
        name: 'xl/worksheets/sheet1.xml',
        content: '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c><v>42</v></c></row></sheetData></worksheet>',
      },
    ]);
    const xlsx = analyzeFileBuffer({ fileName: 'metrics.xlsx', bytes: xlsxZip });
    assert.equal(xlsx.detectedType, 'xlsx');
    assert.match(xlsx.extractedTextPreview, /Name \| Score/);

    const pdf = analyzeFileBuffer({
      fileName: 'note.pdf',
      bytes: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 30 >>\nstream\nBT (NEXORA PDF CHECK) Tj ET\nendstream\nendobj\n%%EOF'),
    });
    assert.equal(pdf.detectedType, 'pdf');
    assert.match(pdf.extractedTextPreview, /NEXORA PDF CHECK/);

    const matches = searchFileContent('line one alpha\nline two beta\nline three alpha', 'alpha');
    assert.equal(matches.length, 2);

    const diff = compareDocuments('v1.txt', 'a\nb\nc', 'v2.txt', 'a\nb\nd');
    assert.deepEqual(diff.addedLines, ['d']);
    assert.deepEqual(diff.removedLines, ['c']);

    const org = suggestFileOrganization(['tax_invoice.pdf', 'budget.xlsx', 'logo.png', 'app.ts']);
    assert.equal(org[0].suggestedFolder, 'Documents/Finance');
    assert.equal(org[1].suggestedFolder, 'Spreadsheets');
    assert.equal(org[2].suggestedFolder, 'Media/Images');
    assert.equal(org[3].suggestedFolder, 'Projects/Code');
  });

  it('executes conditional workflows, retries transient failures, honors approval denials, and never fakes external sends', async () => {
    const dir = makeTempDir();
    try {
      let attemptCount = 0;
      const engine = new WorkflowAutomationEngine({
        baseDir: dir,
        executor: async ({ step }) => {
          if (step.kind === 'research') {
            attemptCount += 1;
            if (attemptCount === 1) return { ok: false, output: '', error: 'temporary timeout' };
            return { ok: true, output: 'Verified market summary ready.' };
          }
          if (step.kind === 'notify_external') {
            return { ok: true, output: 'queued', externalConfirmed: false };
          }
          return { ok: true, output: 'Synthesized deliverable.' };
        },
      });

      const wf = engine.createWorkflow('u1', {
        name: 'Research & Confirm',
        steps: [
          { title: 'Research', kind: 'research', condition: 'always', maxRetries: 2 },
          { title: 'Confirm', kind: 'approval_checkpoint', condition: 'if_prev_ok' },
          { title: 'Send', kind: 'notify_external', condition: 'if_approved' },
        ],
      });

      const run1 = await engine.startRun('u1', wf.id);
      assert.equal(run1.status, 'awaiting_approval');
      assert.equal(attemptCount, 2); // retried transient failure automatically

      const denied = await engine.decideApproval('u1', run1.id, 'deny');
      assert.equal(denied?.status, 'canceled');

      const run2 = await engine.startRun('u1', wf.id);
      const approved = await engine.decideApproval('u1', run2.id, 'approve');
      // External send was unconfirmed -> must report failed instead of claiming success
      assert.equal(approved?.status, 'failed');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
