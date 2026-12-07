/**
 * src/modules/notifications/emailTemplates.js
 *
 * Purpose:
 * Accessible HTML and plain-text email templates in English ('en') and Hindi ('hi')
 * for the CivicReflex notification catalog.
 * Strictly excludes coordinates, anonymous reporter identity, and private officer notes.
 */

const env = require('../../config/env');

const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const TEMPLATES = {
  report_submitted: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Complaint Received — ${ticketNumber}`,
      heading: 'Complaint Registered Successfully',
      body: ({ ticketNumber, category, ward }) =>
        `Your civic complaint (${ticketNumber}) under ${category || 'General'} (${ward || 'Assigned Ward'}) has been registered and queued for review.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] शिकायत प्राप्त हुई — ${ticketNumber}`,
      heading: 'शिकायत सफलतापूर्वक दर्ज की गई',
      body: ({ ticketNumber, category, ward }) =>
        `आपकी नागरिक शिकायत (${ticketNumber}) श्रेणी ${category || 'सामान्य'} (${ward || 'संबंधित वार्ड'}) के अंतर्गत दर्ज कर ली गई है।`
    }
  },
  report_verified: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Complaint Verified — ${ticketNumber}`,
      heading: 'Complaint Verified',
      body: ({ ticketNumber }) =>
        `Your complaint (${ticketNumber}) has been verified and is progressing through municipal review.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] शिकायत सत्यापित — ${ticketNumber}`,
      heading: 'शिकायत सत्यापित हुई',
      body: ({ ticketNumber }) =>
        `आपकी शिकायत (${ticketNumber}) सत्यापित हो गई है और नगर निगम समीक्षा में है।`
    }
  },
  report_rejected: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Complaint Moderation Update — ${ticketNumber}`,
      heading: 'Complaint Closed by Moderation',
      body: ({ ticketNumber }) =>
        `Your complaint (${ticketNumber}) could not be accepted during moderation review. Please check the tracking portal for details.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] शिकायत मॉडरेशन अपडेट — ${ticketNumber}`,
      heading: 'मॉडरेशन द्वारा शिकायत बंद की गई',
      body: ({ ticketNumber }) =>
        `आपकी शिकायत (${ticketNumber}) मॉडरेशन समीक्षा में स्वीकृत नहीं हो सकी। विवरण के लिए ट्रैकिंग पोर्टल देखें।`
    }
  },
  ticket_assigned: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Ticket Assigned — ${ticketNumber}`,
      heading: 'Ticket Assigned for Action',
      body: ({ ticketNumber, department }) =>
        `Ticket ${ticketNumber} has been assigned${department ? ` to ${department}` : ''} for field inspection and resolution.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] टिकट आवंटित — ${ticketNumber}`,
      heading: 'कार्रवाई हेतु टिकट आवंटित',
      body: ({ ticketNumber, department }) =>
        `टिकट ${ticketNumber}${department ? ` (${department})` : ''} को निरीक्षण और समाधान के लिए आवंटित किया गया है।`
    }
  },
  status_change: {
    en: {
      subject: ({ ticketNumber, newStatus }) => `[CivicReflex] Status Update (${newStatus || 'Updated'}) — ${ticketNumber}`,
      heading: 'Ticket Status Updated',
      body: ({ ticketNumber, newStatus }) =>
        `Ticket ${ticketNumber} status has been updated to "${newStatus || 'Updated'}".`
    },
    hi: {
      subject: ({ ticketNumber, newStatus }) => `[CivicReflex] स्थिति अपडेट (${newStatus || 'अपडेट'}) — ${ticketNumber}`,
      heading: 'टिकट की स्थिति अपडेट हुई',
      body: ({ ticketNumber, newStatus }) =>
        `टिकट ${ticketNumber} की स्थिति "${newStatus || 'अपडेट'}" हो गई है।`
    }
  },
  clarification_requested: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Clarification Requested — ${ticketNumber}`,
      heading: 'Additional Clarification Needed',
      body: ({ ticketNumber }) =>
        `Additional clarification has been requested on ticket ${ticketNumber}. The SLA clock is paused until clarification is completed.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] स्पष्टीकरण आवश्यक — ${ticketNumber}`,
      heading: 'अतिरिक्त स्पष्टीकरण का अनुरोध',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} पर अतिरिक्त स्पष्टीकरण मांगा गया है। स्पष्टीकरण पूर्ण होने तक SLA समय रोका गया है।`
    }
  },
  clarification_received: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Clarification Completed — ${ticketNumber}`,
      heading: 'Clarification Received & SLA Resumed',
      body: ({ ticketNumber }) =>
        `Clarification on ticket ${ticketNumber} has been completed and active SLA tracking has resumed.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] स्पष्टीकरण प्राप्त — ${ticketNumber}`,
      heading: 'स्पष्टीकरण प्राप्त व SLA पुनः सक्रिय',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} पर स्पष्टीकरण प्राप्त हो गया है और SLA ट्रैकिंग पुनः शुरू हो गई है।`
    }
  },
  ticket_resolved: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Ticket Resolved — ${ticketNumber}`,
      heading: 'Resolution Recorded — Confirmation Requested',
      body: ({ ticketNumber }) =>
        `Ticket ${ticketNumber} has been marked as Resolved. Please sign in to confirm the resolution or reopen if the issue persists.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] टिकट समाधान — ${ticketNumber}`,
      heading: 'समाधान दर्ज — पुष्टि आवश्यक',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} को समाधान के रूप में चिह्नित किया गया है। कृपया पोर्टल पर पुष्टि करें या समस्या बनी रहने पर पुनः खोलें।`
    }
  },
  ticket_reopened: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Ticket Reopened — ${ticketNumber}`,
      heading: 'Ticket Reopened for Re-Investigation',
      body: ({ ticketNumber }) =>
        `Ticket ${ticketNumber} has been reopened by the reporter and assigned a fresh SLA window.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] टिकट पुनः खोला गया — ${ticketNumber}`,
      heading: 'पुनः जांच हेतु टिकट खोला गया',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} को पुनः खोला गया है और नई SLA समय-सीमा निर्धारित की गई है।`
    }
  },
  sla_warning: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] SLA Warning (L0) — ${ticketNumber}`,
      heading: 'SLA Warning: 80% Window Elapsed',
      body: ({ ticketNumber }) =>
        `Ticket ${ticketNumber} has reached 80% of its SLA resolution window. Immediate action is advised.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] SLA चेतावनी (L0) — ${ticketNumber}`,
      heading: 'SLA चेतावनी: 80% समय समाप्त',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} की SLA समय-सीमा का 80% समय पूरा हो चुका है। कृपया शीघ्र कार्रवाई करें।`
    }
  },
  sla_breached: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] SLA Breached (L1) — ${ticketNumber}`,
      heading: 'Level 1 SLA Breach Alert',
      body: ({ ticketNumber }) =>
        `Ticket ${ticketNumber} has exceeded its SLA resolution deadline and has been escalated to Level 1.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] SLA उल्लंघन (L1) — ${ticketNumber}`,
      heading: 'स्तर 1 SLA उल्लंघन सूचना',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} अपनी SLA समय-सीमा पार कर चुका है और स्तर 1 पर एस्केलेट किया गया है।`
    }
  },
  sla_escalation: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Administrative Escalation (L2) — ${ticketNumber}`,
      heading: 'Level 2 Administrative Escalation',
      body: ({ ticketNumber }) =>
        `Ticket ${ticketNumber} remains unresolved past the administrative escalation threshold and requires immediate supervisor review.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] प्रशासनिक एस्केलेशन (L2) — ${ticketNumber}`,
      heading: 'स्तर 2 प्रशासनिक एस्केलेशन',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} प्रशासनिक एस्केलेशन सीमा के बाद भी अनसुलझा है और तत्काल उच्चाधिकारी समीक्षा आवश्यक है।`
    }
  },
  assignment_timeout: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Unassigned Ticket Timeout — ${ticketNumber}`,
      heading: 'Assignment Deadline Exceeded',
      body: ({ ticketNumber }) =>
        `Ticket ${ticketNumber} has remained unassigned past the assignment deadline. Please allocate it to a field officer.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] आवंटन समय-सीमा समाप्त — ${ticketNumber}`,
      heading: 'टिकट आवंटन समय-सीमा पार',
      body: ({ ticketNumber }) =>
        `टिकट ${ticketNumber} आवंटन समय-सीमा के बाद भी अनावंटित है। कृपया इसे शीघ्र अधिकारी को आवंटित करें।`
    }
  },
  duplicate_merged: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Report Linked to Existing Issue — ${ticketNumber}`,
      heading: 'Report Linked as Duplicate',
      body: ({ ticketNumber, category, ward }) =>
        `Your report (${ticketNumber}, ${category || 'General'} in ${ward || 'your ward'}) has been linked to an active canonical grievance for coordinated resolution.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] शिकायत मौजूदा मामले से जोड़ी गई — ${ticketNumber}`,
      heading: 'शिकायत डुप्लिकेट के रूप में जोड़ी गई',
      body: ({ ticketNumber, category, ward }) =>
        `आपकी शिकायत (${ticketNumber}, ${category || 'सामान्य'}, ${ward || 'वार्ड'}) समन्वित समाधान के लिए एक सक्रिय मुख्य शिकायत से जोड़ दी गई है।`
    }
  },
  duplicate_unmerged: {
    en: {
      subject: ({ ticketNumber }) => `[CivicReflex] Duplicate Link Reversed — ${ticketNumber}`,
      heading: 'Report Restored to Active Queue',
      body: ({ ticketNumber }) =>
        `The duplicate merge for your report (${ticketNumber}) has been reversed and it is now active for independent tracking.`
    },
    hi: {
      subject: ({ ticketNumber }) => `[CivicReflex] डुप्लिकेट लिंक हटाया गया — ${ticketNumber}`,
      heading: 'शिकायत पुनः सक्रिय कतार में बहाल',
      body: ({ ticketNumber }) =>
        `आपकी शिकायत (${ticketNumber}) का डुप्लिकेट विलय वापस ले लिया गया है और अब यह स्वतंत्र रूप से सक्रिय है।`
    }
  }
};

/**
 * Renders HTML and plain-text email content in 'en' or 'hi'.
 * Strips any sensitive fields before rendering.
 */
const renderEmailTemplate = ({ eventType, language = 'en', data = {} }) => {
  const lang = language === 'hi' ? 'hi' : 'en';
  const entry = TEMPLATES[eventType] || TEMPLATES.status_change;
  const tpl = entry[lang] || entry.en;

  const safeData = {
    ticketNumber: data.ticketNumber || 'N/A',
    category: data.category || '',
    ward: data.ward || '',
    department: data.department || '',
    newStatus: data.newStatus || ''
  };

  const baseUrl = String(env.clientUrl || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
  const trackingUrl = `${baseUrl}/track?ticket=${encodeURIComponent(safeData.ticketNumber)}`;

  const subject = tpl.subject(safeData);
  const heading = tpl.heading;
  const bodyText = tpl.body(safeData);
  const ctaLabel = lang === 'hi' ? 'शिकायत की स्थिति देखें' : 'View Ticket on CivicReflex';

  const text = [
    heading,
    '',
    bodyText,
    '',
    `${ctaLabel}: ${trackingUrl}`,
    '',
    'CivicReflex – Citizen Civic Services & Accountability Portal'
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="${lang}">
<head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#F1F5F9;font-family:Arial,Helvetica,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="background:#FFFFFF;border:1px solid #CBD5E1;border-top:4px solid #1E3A8A;">
          <tr>
            <td style="padding:18px 24px;background:#1E3A8A;color:#FFFFFF;">
              <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;">CivicReflex</div>
              <h1 style="margin:4px 0 0;font-size:18px;font-weight:700;">${escapeHtml(heading)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;font-size:15px;line-height:1.6;color:#1E293B;">
              <p style="margin:0 0 16px;">${escapeHtml(bodyText)}</p>
              <p style="margin:0 0 20px;">
                <a href="${escapeHtml(trackingUrl)}" style="display:inline-block;padding:10px 18px;background:#1E3A8A;color:#FFFFFF;text-decoration:none;font-weight:700;border-radius:2px;">
                  ${escapeHtml(ctaLabel)}
                </a>
              </p>
              <p style="margin:0;font-size:12px;color:#64748B;">
                Reference: <strong>${escapeHtml(safeData.ticketNumber)}</strong>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html, trackingUrl };
};

module.exports = {
  TEMPLATES,
  renderEmailTemplate
};
