'use strict';

// Single canonical source of truth for conservative single-agency artist/talent
// affiliation inference (used by both Rental Analytics Core and Legacy V5).
// Policy: classify by artist/talent agency only — never by event organizer/promoter.

const AFFILIATION_RULES = [
  { name: 'GMMTV', patterns: [/\bGMMTV\b/i, /\bPOND\s*PHUWIN\b/i, /\bPOND\s*NARAVIT\b/i, /\bPHUWIN\b/i, /\bJOSS\s*GAWIN\b/i, /\bSKY\s*NANI\b/i, /\bOH\s*MY\s*FOURTH\b/i, /\bFOURTH\s*NATTAWAT\b/i, /\bJUNIOR\s*MARK\b/i, /\bPERTH\s*SANTA\b/i, /\bGEMINI\b/i, /\bWINNY\s*SATANG\b/i, /\bWILLIAM\s*EST\b/i, /\bJASP\.?ER\b/i, /\bDEW\s*TEE\b/i, /\bNAMTAN\s*FILM\b/i, /\bMILK\s*LOVE\b/i, /\bKRIST[\s\-–—]*SINGTO\b/i, /\bLOL\s*FAN\s*FEST\b/i, /\bTICKET\s+TO\s+HEAVEN\b/i, /\bWU\s+DESTINY\b/i, /\bSOTUS\b/i, /MR\.?KILL/i, /CLASS\s*CRUSH\s*CRISIS/i, /\bNANON\b/i, /(?:^|\W)AOU(?:\W|$)/i, /\bLYKN\b/i] },
  { name: 'Domundi / Mandee', patterns: [/\bDMD\b/i, /\bDOMUNDI\b/i, /\bFIRSTONE\b/i, /\bNUNEW\b/i, /\bZEE\s*NUNEW\b/i, /\bKENG\b.*\bNAMPING\b/i, /\bTEETEE[\s\-–—×x&]*POR\b/i, /\bDUANG\s+GO\s+ROUND\b/i, /\bMAGIC\s+LOVER\b/i, /\bDEXX\b/i] },
  { name: 'SM Entertainment', patterns: [/\bNCT\b/i, /\bJNJM\b/i, /\bJENO\b.*\bJAEMIN\b/i, /\bU-KNOW\b/i, /\bSUPER\s*JUNIOR\b/i, /\bTEN\s*:\s*CORE0110\b/i] },
  { name: 'SONRAY MUSIC', patterns: [/\bBUS\s*:\s*LIGHT\s+AS\s+ONE\b/i, /\bSONRAY\b/i] },
  { name: 'Studio Wabi Sabi', patterns: [/\bFOUREVER\s+YOU\b/i, /\bSTUDIO\s+WABI\s+SABI\b/i] },
  { name: 'YG Entertainment', patterns: [/\bBIGBANG\b/i, /\bBABYMONSTER\b/i, /\bBLACKPINK\b/i] },
  { name: 'LLOUD / YG Entertainment', patterns: [/\bLISA\b/i] },
  { name: 'The One Enterprise / One31 / Exact', patterns: [/\bDAOU\s*OFFROAD\b/i] },
  { name: 'JUSTUP', patterns: [/\bUPPOOMPAT\b/i, /\bUP\s+POOMPAT\b/i] },
  { name: 'Butterbear', patterns: [/\bBUTTERBEAR\b/i] },
  { name: 'Artist Official / Midas Promotions', patterns: [/\bMY\s+CHEMICAL\s+ROMANCE\b/i] },
  { name: 'VLAST', patterns: [/\bPLAVE\b/i] },
  { name: 'G’NEST / GMM MUSIC', patterns: [/\bPERSES\b/i] },
  { name: 'GMM Grammy / Genie Records', patterns: [/\bBIG\s*ASS\b/i] },
  { name: 'LOVEiS Entertainment', patterns: [/\bNONT\s*TANONT\b/i, /THE\s*MOMENT\s*OF\s*SPECTACLE/i] },
  { name: 'BOXX MUSIC', patterns: [/INK\s*WARUNTORN/i, /SYNTHPHONY/i] },
  { name: '4NOLOGUE', patterns: [/\bTRINITY\b/i] },
  { name: 'XOXO Entertainment', patterns: [/\bATLAS\b/i, /\b4EVE\b/i] },
  { name: 'Me Mind Y', patterns: [/FORT\s*PEAT/i, /FORTPEAT/i] },
  { name: 'BIGHIT MUSIC / HYBE', patterns: [/\bBTS\b/i] },
  { name: 'HYBE LABELS JAPAN', patterns: [/&TEAM/i, /\bANDTEAM\b/i] },
  { name: 'PLEDIS Entertainment / HYBE', patterns: [/\bTWS\b/i] },
  { name: 'JYP Entertainment', patterns: [/\bYOUNG\s*K\b/i, /\bDAY6\b/i] },
  { name: 'F&F Entertainment', patterns: [/\bAHOF\b/i] }
];

function inferAffiliation(name) {
  const text = String(name || '').normalize('NFKC');
  for (const rule of AFFILIATION_RULES) {
    if (rule.patterns.some(re => re.test(text))) return rule.name;
  }
  return '';
}

module.exports = { AFFILIATION_RULES, inferAffiliation };
