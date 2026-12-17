// Forwards emails with the instance's label to its webhook, which stores them
// in S3 and publishes the statements. The same code serves every instance on
// Gmail. Put it in one Apps Script project with the instance's Config.gs, from
// config/instances/<id>/apps_script/, which defines CONFIG. Set up as in README.md here.
// Needs the Gmail advanced service (Services > + > Gmail API, identifier Gmail),
// which returns the raw email byte for byte, as DKIM verification requires.

function forwardEmailsToS3() {
  const token = PropertiesService.getScriptProperties().getProperty('WEBHOOK_TOKEN');
  if (!token) throw new Error('WEBHOOK_TOKEN is not configured');
  if (typeof Gmail === 'undefined') {
    throw new Error('Enable the Gmail advanced service: Services > + > Gmail API, identifier Gmail');
  }

  const sourceLabel = getOrCreateLabel(CONFIG.label);
  const processedLabel = getOrCreateLabel(CONFIG.processedLabel);

  const threads = GmailApp.search(
    'label:' + sourceLabel.getName() + ' -label:' + processedLabel.getName(),
    0,
    50
  );

  for (const thread of threads) {
    let success = true;

    for (const message of thread.getMessages()) {
      if (!isAddressedToForum(message)) {
        console.log('Skipped, not addressed to the forum: ' + message.getId());
        continue;
      }

      const rawMessage = Gmail.Users.Messages.get('me', message.getId(), {format: 'raw'});

      const payload = {
        message_id: message.getId(),
        thread_id: thread.getId(),
        from: message.getFrom(),
        to: message.getTo(),
        cc: message.getCc(),
        subject: message.getSubject(),
        date: message.getDate().toISOString(),

        authentication: {
          results: message.getHeader('Authentication-Results'),
          arc_results: message.getHeader('ARC-Authentication-Results'),
          received_spf: message.getHeader('Received-SPF')
        },

        headers: {
          dkim_signature: message.getHeader('DKIM-Signature'),
          return_path: message.getHeader('Return-Path'),
          delivered_to: message.getHeader('Delivered-To'),
          original_to: message.getHeader('X-Original-To')
        },
        raw_email_base64url: Utilities.base64EncodeWebSafe(rawMessage.raw),
      };

      try {
        const response = UrlFetchApp.fetch(
          CONFIG.webhookUrl,
          {
            method: 'post',
            contentType: 'application/json',
            headers: {
              'Authorization': 'Bearer ' + token
            },
            payload: JSON.stringify(payload),
            muteHttpExceptions: true
          }
        );

        const status = response.getResponseCode();

        if (status < 200 || status >= 300) {
          console.error('Webhook failed: ' + status);
          success = false;
          break;
        }

      } catch (error) {
        console.error(error);
        success = false;
        break;
      }
    }

    // Mark the thread only after successful delivery.
    if (success) {
      thread.addLabel(processedLabel);
    }
  }
}

// True if To holds a forum address, compared exactly and ignoring case. A copy
// in Cc does not count: the forum must be a main recipient. The webhook checks
// the same. Quoted display names are dropped first, so "forum@…" <x@y.org>
// does not count, nor does a lookalike such as xforum@.
function isAddressedToForum(message) {
  return addressesIn(message.getTo())
    .some(address => CONFIG.forumAddresses.includes(address));
}

function addressesIn(header) {
  const unquoted = (header || '').replace(/"(?:[^"\\]|\\.)*"/g, '');
  return unquoted.toLowerCase().match(/[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g) || [];
}

function getOrCreateLabel(name) {
  return GmailApp.getUserLabelByName(name) ||
         GmailApp.createLabel(name);
}
