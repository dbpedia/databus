var ASN1 = require('asn1js');
const fs = require('fs');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { HttpProxyAgent } = require('http-proxy-agent');

class ServerUtils {

  /**
   * Validates a user-supplied redirect target (e.g. the redirectUrl query parameter).
   * Accepts relative paths (starting with / but not //) and absolute URLs on the
   * Databus's own origin (DATABUS_RESOURCE_BASE_URL). Everything else, including a
   * missing value, falls back to /.
   * @param {*} value the raw value, optionally percent-encoded once more
   * @returns {string} a safe redirect target
   */
  static safeRedirectUrl(value) {
    if (typeof value !== 'string' || value === '') return '/';

    let url = value;
    try {
      url = decodeURIComponent(value);
    } catch {
      // Not encoded (e.g. a literal %): validate the value as it is
    }

    // Browsers ignore control characters and treat \ like /, so /\evil.example is //evil.example
    if (/[\u0000-\u001f\u007f\\]/.test(url)) return '/';

    if (url.startsWith('/')) {
      return url.startsWith('//') ? '/' : url;
    }

    try {
      const target = new URL(url);
      const own = new URL(process.env.DATABUS_RESOURCE_BASE_URL);
      if (target.origin === own.origin) return target.href;
    } catch {
      // Not an absolute URL
    }

    return '/';
  }

  /**
   * Reads the payload claims of a JWT WITHOUT verifying its signature.
   * Only use this on tokens that came from a trusted source (e.g. the OIDC session).
   * @param {string} token
   * @returns {object|null} the payload, or null if the token is malformed
   */
  static decodeJwtPayload(token) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return payload !== null && typeof payload === 'object' ? payload : null;
    } catch {
      return null;
    }
  }

  static getProxyAgent(url) {
    const target = new URL(url);
    const host = target.hostname;

    const noProxyVar =
      process.env.NO_PROXY || process.env.no_proxy || '';
    const noProxy = noProxyVar.split(',').map(s => s.trim()).filter(Boolean);

    if (noProxy.some(np => host === np || host.endsWith('.' + np)))
      return null;

    const httpsProxy =
      process.env.HTTPS_PROXY || process.env.https_proxy;
    const httpProxy =
      process.env.HTTP_PROXY || process.env.http_proxy;

    const proxyUrl = target.protocol === 'https:' ? httpsProxy : httpProxy;

    if (!proxyUrl) return null;

    const agent =
      target.protocol === 'https:'
        ? new HttpsProxyAgent(proxyUrl)
        : new HttpProxyAgent(proxyUrl);

    // Allow MITM proxy certificates (testing only)
    if (process.env.ALLOW_INSECURE_PROXY === 'true') {
      agent.options.rejectUnauthorized = false;
    }

    return agent;
  }

  static setupRequireExtensions() {
    // add a sparql file loading extension (simply read the file as a string)
    require.extensions['.sparql'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };

    require.extensions['.shacl'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };


    require.extensions['.jsonld'] = function (module, filename) {
      module.exports = JSON.parse(fs.readFileSync(filename, 'utf8'));
    };

    require.extensions['.ejs'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };

    require.extensions['.sql'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };

    require.extensions['.md'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };
    require.extensions['.ttl'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };
    require.extensions['.html'] = function (module, filename) {
      module.exports = fs.readFileSync(filename, 'utf8');
    };
  }

  static getRSAModulusAndExponent(pubkey) {
    var unarmor = /-----BEGIN PUBLIC KEY-----([A-Za-z0-9+\/=\s]+)-----END PUBLIC KEY-----/;
    try {
      var pubkeyAsn1 = ASN1.decode(Base64.decode(unarmor.exec(pubkey)[1]));
      var modulusRaw = pubkeyAsn1.sub[1].sub[0].sub[0];
      var modulusStart = modulusRaw.header + modulusRaw.stream.pos + 1;
      var modulusEnd = modulusRaw.length + modulusRaw.stream.pos + modulusRaw.header;
      var modulusHex = modulusRaw.stream.hexDump(modulusStart, modulusEnd);
      var modulus = Hex.decode(modulusHex);
      var exponentRaw = pubkeyAsn1.sub[1].sub[0].sub[1];
      var exponentStart = exponentRaw.header + exponentRaw.stream.pos;
      var exponentEnd = exponentRaw.length + exponentRaw.stream.pos + exponentRaw.header;
      var exponentHex = exponentRaw.stream.hexDump(exponentStart, exponentEnd);
      var exponent = Hex.decode(exponentHex);

      return { success: true, msg: { moduls: modulus, exponent: exponent } };
    }
    catch (err) {
      console.log(err)
      return { success: false, msg: "Failed validating RSA public key." };
    }
  }

  /**
   * Deprecated, use formatTemplate
   */
  static formatQuery(query, placeholderMappings) {

    if (placeholderMappings == undefined) {
      return query;
    }

    for (var placeholder in placeholderMappings) {
      var re = new RegExp('%' + placeholder + '%', "g");

      var insert = placeholderMappings[placeholder];

      query = query.replace(re, insert);
    }

    return query;
  }

  /**
   * placeHolderMappings is a map string => string. This function replaces all
   * occurrances of %key% in query with value.
   */
  static formatTemplate(query, placeholderMappings) {

    if (placeholderMappings == undefined) {
      return query;
    }

    for (var placeholder in placeholderMappings) {
      var re = new RegExp('%' + placeholder + '%', "g");

      var insert = placeholderMappings[placeholder];

      query = query.replace(re, insert);
    }

    return query;
  }

  static formatJsonTemplate(template, placeholderMappings) {

    if (placeholderMappings == undefined) {
      return template;
    }

    var resultString = JSON.stringify(template);

    for (var placeholder in placeholderMappings) {
      var re = new RegExp('%' + placeholder + '%', "g");

      var insert = placeholderMappings[placeholder];

      resultString = resultString.replace(re, insert);
    }

    return JSON.parse(resultString);
  }

  /**
   * Retrieves user info from the https request and returns it in a
   * more readable form
   * @param  {[type]} request [description]
   * @return {[type]}         [description]
   */
  static getAuthInfoFromRequest(req) {

    var result = {};
    result.authenticated = false;

    if (req.databus != undefined) {
      result.authenticated = req.databus.authenticated; //.isAuthenticated();
    }

    result.info = {};

    if (result.authenticated) {

      // result.info.name = req.oidc.user.name;

      if (req.databus != undefined) {
        result.info.accounts = req.databus.accounts;
        result.info.webIds = req.databus.webIds;
        result.info.oidc_name = req.databus.oidc_name;
        result.info.oidc_email = req.databus.oidc_email;
        result.info.apiKeys = req.databus.apiKeys;
      }
    }

    /*
          var result = {};
          result.authenticated = false;
    
          if (request.kauth != undefined && request.kauth.grant != undefined) {
    
             result.authenticated = true;
             result.info = {};
             result.info.name = request.kauth.grant.id_token.content.name;
             result.info.username = request.kauth.grant.id_token.content.preferred_username;
             try {
                result.info.roles = request.kauth.grant.access_token.content.resource_access.website.roles;
             } catch (e) {
                result.info.roles = [];
             }
          }
    */
    return result;
  };

  static getRequestUri(request) {
    let host = request.hostname;
    let headerHost = request.headers.host.split(':');
    let port = headerHost[1] || '';
    let protocol = host == 'localhost' ? 'http' : 'https';
    return protocol + '://' + host + (port === '' ? '' : ':' + port);
  }

  static NOT_HTML_ACCEPTED(req, res, next) {
    var acceptHeader = req.get('Accept');

    if (acceptHeader == undefined) {
      return next();
    }

    if (acceptHeader.includes('html')) {
      return next("route");
    }

    return next();
  }

  static HTML_ACCEPTED(req, res, next) {
    var acceptHeader = req.get('Accept');

    if (acceptHeader == undefined) {
      return next("route");
    }

    return acceptHeader.includes("html") ? next() : next("route");
  }

  static RDF_ACCEPTED(req, res, next) {
    var acceptHeader = req.get('Accept');
    return acceptHeader?.includes('rdf+turtle') ? next() : next("route");
  }

  static SPARQL_ACCEPTED(req, res, next) {
    var acceptHeader = req.get('Accept');
    return acceptHeader?.includes('sparql') ? next() : next("route");
  }

  static JSON_ACCEPTED(req, res, next) {
    var acceptHeader = req.get('Accept');
    return acceptHeader?.includes('json') ? next() : next("route");
  }

  static WGET(req, res, next) {

  }

}

module.exports = ServerUtils
