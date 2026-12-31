import { createRequire } from 'node:module';
import { installDomHelpers } from '@ally/browser/dom';
import type { AllyPage as Page } from '@ally/browser/page';
import type { AuditEngine, EngineOutput } from '@ally/core';
import { HTMLCS_ENGINE } from './metadata.js';
import { countHtmlCsMessages, normalizeHtmlCsResults } from './normalize.js';
import type { HtmlCsRawOutput } from './normalize.js';

const require = createRequire(import.meta.url);
const htmlCsSourcePath = require.resolve('html_codesniffer/build/HTMLCS.js');
const htmlCsPackage = require('html_codesniffer/package.json') as { readonly version?: string };

export function createHtmlCsEngine(): AuditEngine<Page, HtmlCsRawOutput> {
  return {
    id: HTMLCS_ENGINE.id,
    name: HTMLCS_ENGINE.name,
    homepage: HTMLCS_ENGINE.homepage,
    license: HTMLCS_ENGINE.license,
    ...(htmlCsPackage.version === undefined ? {} : { version: htmlCsPackage.version }),

    async run({ page }): Promise<EngineOutput<HtmlCsRawOutput>> {
      await installDomHelpers(page);
      await page.addScriptTag({ path: htmlCsSourcePath });

      const raw = await page.evaluate(() => {
        return new Promise<HtmlCsRawOutput>((resolve, reject) => {
          const global = window as unknown as {
            HTMLCS?: {
              getTranslation(key: string): string | undefined;
              getMessages(): readonly {
                type: number;
                msg: string;
                code: string;
                element?: Element | Document;
              }[];
              process(
                standard: string,
                content: Document,
                callback: () => void,
                failCallback?: () => void,
                language?: string,
              ): void;
            };
            __allyDom?: {
              describe(element: Element): {
                path: string;
                tagName: string;
                label: string;
                html: string;
              };
            };
          };

          const htmlcs = global.HTMLCS;
          if (htmlcs === undefined) {
            reject(new Error('HTML_CodeSniffer did not install a global HTMLCS object.'));
            return;
          }

          // Its autocomplete rule asks for `InvalidAutoComplete_…` and its texts are
          // called `InvalidAutocomplete_…`, so one such error aborted the engine.
          const translate = htmlcs.getTranslation.bind(htmlcs);
          htmlcs.getTranslation = (key) =>
            translate(key) ??
            translate(key.replace('InvalidAutoComplete', 'InvalidAutocomplete')) ??
            key;

          htmlcs.process(
            'WCAG2AA',
            // The document, not <html>: rules look ids up with `getElementById`,
            // which elements do not have, and one such rule aborts the engine.
            document,
            () => {
              resolve({
                standard: 'WCAG2AA',
                messages: htmlcs.getMessages().map((message) => {
                  // Page-level messages point at the document itself, which has
                  // no attributes or markup to describe.
                  const element =
                    message.element === document
                      ? document.documentElement
                      : (message.element as Element | undefined);
                  const target =
                    element === undefined ? undefined : global.__allyDom?.describe(element);
                  return {
                    type: message.type,
                    typeName:
                      message.type === 1
                        ? 'error'
                        : message.type === 2
                          ? 'warning'
                          : message.type === 3
                            ? 'notice'
                            : 'unknown',
                    message: message.msg,
                    code: message.code,
                    ...(target === undefined
                      ? {}
                      : {
                          target: {
                            path: target.path,
                            html: target.html,
                            label: target.label,
                            tagName: target.tagName,
                          },
                        }),
                  };
                }),
              });
            },
            () => reject(new Error('HTML_CodeSniffer failed to load the WCAG2AA standard.')),
            'en',
          );
        });
      });

      return {
        raw,
        rawCount: countHtmlCsMessages(raw),
        ...(htmlCsPackage.version === undefined ? {} : { version: htmlCsPackage.version }),
      };
    },

    normalize: normalizeHtmlCsResults,
  };
}
