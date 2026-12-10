import { workflow, node, trigger, sticky, switchCase, ifElse, languageModel, outputParser, expr, newCredential } from '@n8n/workflow-sdk';

const leadForm = trigger({
  type: 'n8n-nodes-base.formTrigger',
  version: 2.8,
  config: {
    name: 'Lead Enquiry Form',
    parameters: {
      formTitle: 'Find your next home',
      formDescription: 'Tell us what you are looking for and an agent will get back to you. (Demo: Claude qualifies the lead and drafts the reply instantly.)',
      formFields: {
        values: [
          { fieldLabel: 'Full name', fieldName: 'name', fieldType: 'text', requiredField: true },
          { fieldLabel: 'Email', fieldName: 'email', fieldType: 'email', requiredField: true },
          {
            fieldLabel: 'I want to',
            fieldName: 'looking_for',
            fieldType: 'dropdown',
            requiredField: true,
            fieldOptions: { values: [{ option: 'Buy' }, { option: 'Sell' }, { option: 'Rent' }, { option: 'Invest' }, { option: 'Not sure yet' }] }
          },
          { fieldLabel: 'Your message', fieldName: 'message', fieldType: 'textarea', requiredField: true, placeholder: 'e.g. Looking for a 2-bed condo near downtown, budget around $700k, moving in spring' }
        ]
      },
      responseMode: 'lastNode',
      options: { path: 'lead-triage', buttonLabel: 'Send enquiry', ignoreBots: true }
    }
  },
  output: [{ name: 'Sam Lee', email: 'sam@example.com', looking_for: 'Buy', message: 'Pre-approved for $750k, want a 2-bed condo downtown, need to move by March.', submittedAt: '2026-12-10T10:00:00Z', formMode: 'test' }]
});

const leadApi = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.3,
  config: {
    name: 'Lead API',
    parameters: { httpMethod: 'POST', path: 'lead-triage-api', responseMode: 'responseNode', options: {} }
  },
  output: [{ body: { name: 'Sam Lee', email: 'sam@example.com', looking_for: 'Buy', message: 'Pre-approved for $750k, want a 2-bed condo downtown, need to move by March.', source: 'eval' } }]
});

const normalizeLead = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Normalize Lead',
    parameters: {
      mode: 'manual',
      includeOtherFields: false,
      assignments: {
        assignments: [
          { id: 'lead-name', name: 'lead_name', value: expr('{{ ($json.name ?? $json.body?.name ?? "").trim() }}'), type: 'string' },
          { id: 'lead-email', name: 'lead_email', value: expr('{{ ($json.email ?? $json.body?.email ?? "").trim().toLowerCase() }}'), type: 'string' },
          { id: 'lead-looking', name: 'looking_for', value: expr('{{ $json.looking_for ?? $json.body?.looking_for ?? "Not sure yet" }}'), type: 'string' },
          { id: 'lead-message', name: 'message', value: expr('{{ ($json.message ?? $json.body?.message ?? "").trim() }}'), type: 'string' },
          { id: 'lead-source', name: 'source', value: expr('{{ $json.body ? String($json.body.source ?? "api") : "form" }}'), type: 'string' }
        ]
      }
    }
  },
  output: [{ lead_name: 'Sam Lee', lead_email: 'sam@example.com', looking_for: 'Buy', message: 'Pre-approved for $750k, want a 2-bed condo downtown, need to move by March.', source: 'eval' }]
});

const claudeModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
  version: 1.6,
  config: {
    name: 'Claude',
    parameters: {
      model: { __rl: true, mode: 'list', value: 'claude-sonnet-5', cachedResultName: 'Claude Sonnet 5' },
      options: { maxTokensToSample: 1500 }
    },
    credentials: { anthropicApi: newCredential('Anthropic') }
  }
});

const leadSchema = outputParser({
  type: '@n8n/n8n-nodes-langchain.outputParserStructured',
  version: 1.3,
  config: {
    name: 'Lead Schema',
    parameters: {
      schemaType: 'manual',
      inputSchema: JSON.stringify({
        type: 'object',
        properties: {
          intent: { type: 'string', enum: ['buy', 'sell', 'rent', 'invest', 'other'] },
          budget: { type: 'string', description: 'Budget or price range stated by the lead, or "unknown"' },
          area: { type: 'string', description: 'Neighbourhood or area, or "unknown"' },
          timeline: { type: 'string', description: 'When they want to move or act, or "unknown"' },
          score: { type: 'integer', minimum: 1, maximum: 10 },
          priority: { type: 'string', enum: ['hot', 'warm', 'cold'] },
          reasoning: { type: 'string', description: 'One sentence on why this priority' },
          draft_reply: { type: 'string', description: 'Short, friendly email reply to the lead, signed "The Team"' }
        },
        required: ['intent', 'budget', 'area', 'timeline', 'score', 'priority', 'reasoning', 'draft_reply']
      }, null, 2)
    }
  }
});

const qualifyLead = node({
  type: '@n8n/n8n-nodes-langchain.chainLlm',
  version: 1.9,
  config: {
    name: 'Qualify Lead with Claude',
    onError: 'continueRegularOutput',
    retryOnFail: true,
    maxTries: 2,
    waitBetweenTries: 1000,
    parameters: {
      promptType: 'define',
      text: expr('Today\'s date: {{ $now.toFormat(\'cccc d LLLL yyyy\') }}\nLead name: {{ $json.lead_name }}\nWants to: {{ $json.looking_for }}\nMessage:\n{{ $json.message }}'),
      hasOutputParser: true,
      messages: {
        messageValues: [
          {
            type: 'SystemMessagePromptTemplate',
            message: 'You qualify inbound real-estate leads for a busy agent. Extract intent, budget, area and timeline (use "unknown" when not stated, never guess). Score 1-10 and set priority:\n- hot (8-10): clear budget or pre-approval AND a timeline within 3 months, or a seller ready to list.\n- warm (4-7): real interest but missing budget or timeline.\n- cold (1-3): browsing, vague, far-off, or off-topic/spam.\nMeasure every timeline against today\'s date, which is given with each lead. A named month or date counts as within 3 months only if it falls no more than 3 months after today.\nExamples:\n"Pre-approved $600k, need a 3-bed by February" -> hot, 9.\n"Thinking about selling next year, what is my house worth?" -> warm, 5.\n"just looking" -> cold, 2.\nWrite draft_reply as a short, warm email (60-110 words) that uses their name, reflects what they asked for, and proposes one concrete next step (a call for hot, a couple of questions for warm, a helpful resource for cold). Do not invent listings, prices or facts.'
          }
        ]
      }
    },
    subnodes: { model: claudeModel, outputParser: leadSchema }
  },
  output: [{ output: { intent: 'buy', budget: '$750k (pre-approved)', area: 'Downtown', timeline: 'By March', score: 9, priority: 'hot', reasoning: 'Pre-approved budget and a move date within 3 months.', draft_reply: 'Hi Sam, thanks for reaching out...' } }]
});

const routeByPriority = switchCase({
  version: 3.2,
  config: {
    name: 'Route by Priority',
    parameters: {
      rules: {
        values: [
          { outputKey: 'Hot', conditions: { options: { caseSensitive: false, leftValue: '', typeValidation: 'loose' }, conditions: [{ leftValue: expr('{{ $json.output.priority }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'hot' }], combinator: 'and' } },
          { outputKey: 'Warm', conditions: { options: { caseSensitive: false, leftValue: '', typeValidation: 'loose' }, conditions: [{ leftValue: expr('{{ $json.output.priority }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'warm' }], combinator: 'and' } },
          { outputKey: 'Cold', conditions: { options: { caseSensitive: false, leftValue: '', typeValidation: 'loose' }, conditions: [{ leftValue: expr('{{ $json.output.priority }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'cold' }], combinator: 'and' } }
        ]
      },
      options: { fallbackOutput: 'extra', renameFallbackOutput: 'Needs review' }
    }
  }
});

const hotAction = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Hot: Call Within 1 Hour',
    parameters: { mode: 'manual', includeOtherFields: true, assignments: { assignments: [{ id: 'hot-action', name: 'next_action', value: 'Call within 1 hour, then send the drafted reply', type: 'string' }] } }
  },
  output: [{ next_action: 'Call within 1 hour, then send the drafted reply' }]
});

const warmAction = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Warm: Send Drafted Reply',
    parameters: { mode: 'manual', includeOtherFields: true, assignments: { assignments: [{ id: 'warm-action', name: 'next_action', value: 'Send the drafted reply today and follow up in 3 days', type: 'string' }] } }
  },
  output: [{ next_action: 'Send the drafted reply today and follow up in 3 days' }]
});

const coldAction = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Cold: Add to Nurture List',
    parameters: { mode: 'manual', includeOtherFields: true, assignments: { assignments: [{ id: 'cold-action', name: 'next_action', value: 'Add to monthly newsletter / nurture list', type: 'string' }] } }
  },
  output: [{ next_action: 'Add to monthly newsletter / nurture list' }]
});

const reviewAction = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Fallback: Manual Review',
    parameters: { mode: 'manual', includeOtherFields: true, assignments: { assignments: [{ id: 'review-action', name: 'next_action', value: 'Manual review: AI could not classify this lead', type: 'string' }] } }
  },
  output: [{ next_action: 'Manual review: AI could not classify this lead' }]
});

const prepareRow = node({
  type: 'n8n-nodes-base.set',
  version: 3.4,
  config: {
    name: 'Prepare Lead Record',
    parameters: {
      mode: 'manual',
      includeOtherFields: false,
      assignments: {
        assignments: [
          { id: 'r-name', name: 'lead_name', value: expr("{{ $('Normalize Lead').item.json.lead_name }}"), type: 'string' },
          { id: 'r-email', name: 'lead_email', value: expr("{{ $('Normalize Lead').item.json.lead_email }}"), type: 'string' },
          { id: 'r-message', name: 'message', value: expr("{{ $('Normalize Lead').item.json.message }}"), type: 'string' },
          { id: 'r-intent', name: 'intent', value: expr('{{ $json.output?.intent ?? "other" }}'), type: 'string' },
          { id: 'r-budget', name: 'budget', value: expr('{{ $json.output?.budget ?? "unknown" }}'), type: 'string' },
          { id: 'r-area', name: 'area', value: expr('{{ $json.output?.area ?? "unknown" }}'), type: 'string' },
          { id: 'r-timeline', name: 'timeline', value: expr('{{ $json.output?.timeline ?? "unknown" }}'), type: 'string' },
          { id: 'r-score', name: 'score', value: expr('{{ $json.output?.score ?? 0 }}'), type: 'number' },
          { id: 'r-priority', name: 'priority', value: expr('{{ $json.output?.priority ?? "review" }}'), type: 'string' },
          { id: 'r-reasoning', name: 'reasoning', value: expr('{{ $json.output?.reasoning ?? "" }}'), type: 'string' },
          { id: 'r-next', name: 'next_action', value: expr('{{ $json.next_action }}'), type: 'string' },
          { id: 'r-reply', name: 'draft_reply', value: expr('{{ $json.output?.draft_reply ?? "" }}'), type: 'string' },
          { id: 'r-source', name: 'source', value: expr("{{ $('Normalize Lead').item.json.source }}"), type: 'string' }
        ]
      }
    }
  },
  output: [{ lead_name: 'Sam Lee', lead_email: 'sam@example.com', message: 'Pre-approved for $750k...', intent: 'buy', budget: '$750k', area: 'Downtown', timeline: 'By March', score: 9, priority: 'hot', reasoning: 'Pre-approved and moving soon.', next_action: 'Call within 1 hour, then send the drafted reply', draft_reply: 'Hi Sam...' }]
});

const saveLead = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Save Lead to Table',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'lm6s66u8LsdJT5Es', cachedResultName: 'ai_lead_triage' },
      columns: {
        mappingMode: 'autoMapInputData',
        value: null
      }
    }
  },
  output: [{ id: 1, createdAt: '2026-12-10T10:00:01Z', updatedAt: '2026-12-10T10:00:01Z' }]
});

const isEvalRun = ifElse({
  version: 2.4,
  config: {
    name: 'Eval Run?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.source }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'eval' }],
        combinator: 'and'
      },
      options: {}
    }
  }
});

const fromForm = ifElse({
  version: 2.4,
  config: {
    name: 'From Form?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr("{{ $('Prepare Lead Record').item.json.source }}"), operator: { type: 'string', operation: 'equals' }, rightValue: 'form' }],
        combinator: 'and'
      },
      options: {}
    }
  }
});

const respondWithResult = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Respond with Result',
    parameters: { respondWith: 'json', responseBody: expr("{{ JSON.stringify($('Prepare Lead Record').item.json) }}"), options: {} }
  }
});

const resultPage = node({
  type: 'n8n-nodes-base.form',
  version: 2.6,
  config: {
    name: 'Show Triage Result',
    parameters: {
      operation: 'completion',
      respondWith: 'showText',
      responseText: expr('<h2>Thanks, {{ $("Prepare Lead Record").item.json.lead_name }}! We\'ll be in touch shortly.</h2>' +
        '<hr><p><b>Demo: what the agent sees</b></p>' +
        '<p><b>Priority:</b> {{ $("Prepare Lead Record").item.json.priority.toUpperCase() }} ({{ $("Prepare Lead Record").item.json.score }}/10)<br>' +
        '<b>Intent:</b> {{ $("Prepare Lead Record").item.json.intent }} &middot; <b>Budget:</b> {{ $("Prepare Lead Record").item.json.budget }} &middot; <b>Area:</b> {{ $("Prepare Lead Record").item.json.area }} &middot; <b>Timeline:</b> {{ $("Prepare Lead Record").item.json.timeline }}<br>' +
        '<b>Why:</b> {{ $("Prepare Lead Record").item.json.reasoning }}<br>' +
        '<b>Next action:</b> {{ $("Prepare Lead Record").item.json.next_action }}</p>' +
        '<p><b>Drafted reply:</b></p><p style="white-space:pre-wrap">{{ $("Prepare Lead Record").item.json.draft_reply }}</p>')
    }
  }
});

const overview = sticky('## AI Lead Triage (n8n + Claude)\nA lead fills in the form → Claude extracts intent, budget, area and timeline, scores the lead 1-10 and drafts a personal reply → the lead is routed hot / warm / cold → saved to the ai_lead_triage data table with a next action.\n\nSwap the form for a website webhook, and the data table for HubSpot, Follow Up Boss or Google Sheets, without touching the AI step.', [], { color: 4 });

export default workflow('ai-lead-triage', 'AI Lead Triage (Claude)')
  .add(leadForm)
  .to(normalizeLead)
  .add(leadApi)
  .to(normalizeLead)
  .to(qualifyLead)
  .to(routeByPriority
    .onCase(0, hotAction.to(prepareRow))
    .onCase(1, warmAction.to(prepareRow))
    .onCase(2, coldAction.to(prepareRow))
    .onCase(3, reviewAction.to(prepareRow)))
  .add(prepareRow)
  .to(isEvalRun
    .onTrue(respondWithResult)
    .onFalse(saveLead.to(fromForm
      .onTrue(resultPage)
      .onFalse(respondWithResult))))
  .add(overview)
  .group('Qualify with Claude', [normalizeLead, qualifyLead, claudeModel, leadSchema], { description: 'Cleans the form or API input, then Claude extracts budget, area and timeline, scores the lead and drafts a reply' })
  .group('Route by priority', [routeByPriority, hotAction, warmAction, coldAction, reviewAction, prepareRow], { description: 'Sends each lead down the hot, warm, cold or needs-review path and builds one record with its next action and source' });
