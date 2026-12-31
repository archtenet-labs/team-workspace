export const docsToolSchemas = [
  {
    name: 'docs_map',
    description:
      'Return a structured outline (table of contents) of the team documentation under docs/: ' +
      'every markdown file with its title, a one-line summary, and its H2/H3 sections ' +
      '(full heading path, line range, and a short summary each). ' +
      'Use this FIRST to locate which doc/section is relevant, then read the full file at the ' +
      'given path and line range. Optionally pass a filter to only return files whose title, ' +
      'path, section headings or summaries contain the substring.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description:
            'Optional case-insensitive substring to narrow results (matches file title, path, ' +
            'section headings and summaries).',
        },
      },
    },
  },
];

export const docsSearchToolSchemas = [
  {
    name: 'docs_search',
    description:
      'Search the Workspace knowledge base by meaning and by exact name: team docs (docs/), ' +
      'lib/infra READMEs, and other curated markdown ' +
      'across the workspace. Returns the most relevant sections as pointers (workspace-relative ' +
      'file path, heading, line range, snippet, score) so you can then read the full file. ' +
      'Ask in your own words, or give an exact name such as role:workspace:team_lead. ' +
      'Describes how things work now; plans and dated records are in docs_search_work. ' +
      'Opt-in: only available when DOCS_SEARCH_ENABLED=true and the index has been built.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural-language or keyword query, e.g. "how does M2M authentication work".',
        },
        limit: {
          type: 'number',
          description: 'Max number of sections to return (default 5, max 20).',
          default: 5,
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'docs_search_work',
    description:
      'Search planned and past work, open or closed, when you need to know what is intended, what was ' +
      'decided or what happened: specs, task plans, release runbooks, spikes and incidents. Returns ' +
      'pointers like docs_search, each with its kind. A result is a plan or a record of its date, ' +
      'never proof of how the system works now.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural-language or keyword query, e.g. "is anyone changing the checkout price check" or a ticket code.',
        },
        limit: {
          type: 'number',
          description: 'Max number of sections to return (default 5, max 20).',
          default: 5,
        },
      },
      required: ['query'],
    },
  },
];
