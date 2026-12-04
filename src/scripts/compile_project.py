import sys, scriptengine as script_engine, os, traceback, json


# ============================================================================
# Inlined helpers (shared shape with get_compile_messages.py).
# Inlined rather than imported because the IPC executor concatenates helper
# scripts at runtime; siblings in src/scripts/ don't have a sys.path entry.
# Keep these two copies in sync.
# ============================================================================

_JSON_INT64_MAX = 9223372036854775807


def _coerce_int(v):
    if v is None:
        return None
    try:
        return int(v)
    except (TypeError, ValueError, OverflowError):
        return None


def _coerce_str(v):
    if v is None:
        return None
    try:
        return str(v)
    except Exception:
        return None


def _coerce_for_json(obj):
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, (int, long)):  # noqa: F821
        try:
            if obj > _JSON_INT64_MAX or obj < -_JSON_INT64_MAX - 1:
                return str(obj)
            return int(obj)
        except Exception:
            return str(obj)
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            try:
                key = k if isinstance(k, str) else str(k)
            except Exception:
                continue
            out[key] = _coerce_for_json(v)
        return out
    if isinstance(obj, (list, tuple)):
        return [_coerce_for_json(v) for v in obj]
    return obj


def _build_message_entry(msg, category_name=None):
    entry = {}
    if hasattr(msg, 'severity'):
        try:
            sev = str(msg.severity).lower()
        except Exception:
            sev = 'unknown'
        if 'error' in sev:
            entry['severity'] = 'error'
        elif 'warning' in sev:
            entry['severity'] = 'warning'
        elif 'info' in sev:
            entry['severity'] = 'info'
        else:
            entry['severity'] = sev
    else:
        entry['severity'] = 'unknown'
    text = None
    for attr in ('text', 'message'):
        if hasattr(msg, attr):
            text = _coerce_str(getattr(msg, attr))
            if text is not None:
                break
    if text is None:
        text = _coerce_str(msg)
    entry['text'] = text
    if hasattr(msg, 'object_name'):
        entry['object'] = _coerce_str(msg.object_name)
    elif hasattr(msg, 'source'):
        entry['object'] = _coerce_str(msg.source)
    if hasattr(msg, 'line_number'):
        entry['line'] = _coerce_int(msg.line_number)
    elif hasattr(msg, 'position'):
        entry['line'] = _coerce_int(msg.position)
    cat = None
    for attr in ('category', 'category_name', 'category_guid'):
        if hasattr(msg, attr):
            try:
                v = getattr(msg, attr)
                if v is not None:
                    cat = _coerce_str(v)
                    if cat:
                        break
            except Exception:
                pass
    if not cat and category_name:
        cat = category_name
    if cat:
        entry['category'] = cat
    return entry


def _enumerate_categories(script_engine_arg):
    """Returns a list of (label, category_guid_or_None) tuples for every
    message category the IDE exposes plus a (None, None) sentinel for the
    no-filter call.

    Discovery path: script_engine.system.get_message_categories() (the
    METHOD) returns the live List[Guid] of category IDs registered in
    this IDE session. script_engine.system.get_message_category_description(guid)
    gives the human-readable label per category ('Build', 'Application
    Composer', 'SVN', 'Script Messages', 'Additional code checks', etc.).

    History: pre-0.6.4 the function looked at `system.message_categories`
    (a property) which doesn't exist, then fell back to a hardcoded list
    of GUIDs that happened to NOT include the actual Build category
    (97f48d64-a2a3-4856-b640-75c046e37ea9). Result: compile errors were
    invisible. Verified by diagnostic probe with intentional syntax-error
    injection on 2026-04-29."""
    cats = [('<default-no-filter>', None)]
    se_sys = getattr(script_engine_arg, 'system', None)
    if se_sys is None or not hasattr(se_sys, 'get_message_categories'):
        return cats
    try:
        guids = se_sys.get_message_categories()
    except Exception as e:
        print("DEBUG: get_message_categories() raised: %s" % e)
        return cats
    if guids is None:
        return cats
    for g in guids:
        label = None
        try:
            if hasattr(se_sys, 'get_message_category_description'):
                label = _coerce_str(se_sys.get_message_category_description(g))
        except Exception:
            label = None
        if not label:
            label = _coerce_str(g) or '<unnamed>'
        cats.append((label, g))
    return cats


def _extract_all_messages(target_app, script_engine_arg):
    all_entries = []
    seen = set()

    def _add(entry):
        key = (
            entry.get('severity'),
            entry.get('text'),
            entry.get('object'),
            entry.get('line'),
        )
        if key in seen:
            return False
        seen.add(key)
        all_entries.append(entry)
        return True

    if target_app is not None and hasattr(target_app, 'get_message_objects'):
        for label, cat in _enumerate_categories(script_engine_arg):
            try:
                if cat is None:
                    msgs = target_app.get_message_objects()
                else:
                    try:
                        msgs = target_app.get_message_objects(cat)
                    except TypeError:
                        continue
            except Exception as e:
                print("DEBUG: app.get_message_objects(%s) failed: %s" % (label, e))
                continue
            if not msgs:
                continue
            count_before = len(all_entries)
            try:
                for m in msgs:
                    try:
                        _add(_build_message_entry(m, label))
                    except Exception:
                        pass
            except Exception:
                pass
            added = len(all_entries) - count_before
            if added > 0:
                print("DEBUG: app.get_message_objects(%s) added %d new" % (label, added))

    se_sys = getattr(script_engine_arg, 'system', None)
    if se_sys is not None and hasattr(se_sys, 'get_message_objects'):
        for label, cat in _enumerate_categories(script_engine_arg):
            try:
                if cat is None:
                    msgs = se_sys.get_message_objects()
                else:
                    try:
                        msgs = se_sys.get_message_objects(cat)
                    except TypeError:
                        continue
            except Exception as e:
                print("DEBUG: system.get_message_objects(%s) failed: %s" % (label, e))
                continue
            if not msgs:
                continue
            count_before = len(all_entries)
            try:
                for m in msgs:
                    try:
                        _add(_build_message_entry(m, label))
                    except Exception:
                        pass
            except Exception:
                pass
            added = len(all_entries) - count_before
            if added > 0:
                print("DEBUG: system.get_message_objects(%s) added %d new" % (label, added))

    if se_sys is not None and hasattr(se_sys, 'get_messages'):
        try:
            msgs = se_sys.get_messages()
            if msgs:
                count_before = len(all_entries)
                for m in msgs:
                    try:
                        _add(_build_message_entry(m, '<legacy>'))
                    except Exception:
                        pass
                added = len(all_entries) - count_before
                if added > 0:
                    print("DEBUG: system.get_messages() added %d new" % added)
        except Exception as e:
            print("DEBUG: system.get_messages() failed: %s" % e)

    return all_entries


def _count_severity(entries):
    e = w = i = o = 0
    for entry in entries:
        sev = entry.get('severity', 'unknown')
        if sev == 'error':
            e += 1
        elif sev == 'warning':
            w += 1
        elif sev == 'info':
            i += 1
        else:
            o += 1
    return e, w, i, o


def _ascii_json(text):
    """Escape every character above ASCII as a JSON unicode escape.

    json.dumps(ensure_ascii=False) leaves such characters only inside string
    literals, where the escape is valid JSON. Strings are UTF-16 under
    IronPython, so a character above U+FFFF arrives as two surrogates and
    becomes two escapes.
    """
    out = []
    for ch in text:
        code = ord(ch)
        if code < 0x7F:
            out.append(ch)
        elif code > 0xFFFF:
            code -= 0x10000
            out.append('\\u%04x\\u%04x' % (0xD800 + (code >> 10), 0xDC00 + (code & 0x3FF)))
        else:
            out.append('\\u%04x' % code)
    return ''.join(out)


def _dump_messages(data):
    # ensure_ascii=False, then escape here: the json library CODESYS ships
    # (ScriptLib, IronPython 2.7) decodes any str holding a character in
    # U+0080..U+00FF as UTF-8 on its ensure_ascii=True path and raises
    # UnicodeDecodeError, so one degree sign in a quoted source line hid
    # every message and count of the build.
    try:
        text = json.dumps(data, ensure_ascii=False)
    except TypeError as je:
        print("WARN: json.dumps raised %s, retrying with default=str fallback" % je)
        text = json.dumps(data, ensure_ascii=False, default=lambda o: str(o))
    return _ascii_json(text)


def _render_messages_block(entries):
    data = _coerce_for_json(entries)
    try:
        messages_json = _dump_messages(data)
    except Exception as whole_err:
        # One message that cannot be serialized must not hide the rest.
        print("WARN: messages could not be serialized as a whole (%s); serializing one by one" % whole_err)
        parts = []
        for entry in data:
            try:
                parts.append(_dump_messages(entry))
            except Exception as one_err:
                sev = entry.get('severity') if isinstance(entry, dict) else None
                parts.append(_dump_messages({
                    'severity': sev if isinstance(sev, str) else 'unknown',
                    'text': '(message could not be serialized: %s)' % type(one_err).__name__,
                }))
        messages_json = '[' + ', '.join(parts) + ']'
    e, w, i, o = _count_severity(entries)
    return messages_json, e, w, i, o


# ============================================================================
# Main
# ============================================================================

try:
    print("DEBUG: compile_project script: Project='%s'" % PROJECT_FILE_PATH)
    primary_project = ensure_project_open(PROJECT_FILE_PATH)
    if 'apply_application_selection' in globals():
        apply_application_selection(primary_project)
    project_name = os.path.basename(PROJECT_FILE_PATH)
    target_app = None
    app_name = "N/A"

    # A library project has no application to build: CODESYS checks it with
    # "Check all Pool Objects" (IScriptProject5.check_all_pool_objects), and
    # the results land in the same message categories.
    _is_library = PROJECT_FILE_PATH.lower().endswith(".library")
    if not _is_library:
        try:
            _is_library = primary_project.active_application is None and not any(
                getattr(c, 'is_application', False) for c in primary_project.get_children(True))
        except Exception:
            _is_library = False
    if _is_library:
        if not hasattr(primary_project, 'check_all_pool_objects'):
            raise RuntimeError("This CODESYS version cannot check a library project by script (no check_all_pool_objects).")
        print("DEBUG: library project: check_all_pool_objects()")
        try:
            script_engine.system.clear_messages()
        except Exception:
            pass
        primary_project.check_all_pool_objects()
        messages = _extract_all_messages(None, script_engine)
        messages_json, errors, warnings, infos, others = _render_messages_block(messages)
        print("### COMPILE_MESSAGES_START ###")
        print(messages_json)
        print("### COMPILE_MESSAGES_END ###")
        print("Checked library (all pool objects): %s" % project_name)
        print("Errors: %d" % errors)
        print("Warnings: %d" % warnings)
        print("Infos: %d" % infos)
        print("Others: %d" % others)
        print("Total: %d" % len(messages))
        print("SCRIPT_SUCCESS: Library checked (Check all Pool Objects).")
        sys.exit(0)

    try:
        target_app = primary_project.active_application
        if target_app:
            app_name = getattr(target_app, 'get_name', lambda: "Unnamed App (Active)")()
            print("DEBUG: Found active application: %s" % app_name)
    except Exception as active_err:
        print("WARN: Could not get active application: %s. Searching..." % active_err)

    if not target_app:
        print("DEBUG: Searching for first compilable application...")
        apps = []
        try:
            all_children = primary_project.get_children(True)
            for child in all_children:
                if hasattr(child, 'is_application') and child.is_application and hasattr(child, 'build'):
                    app_name_found = getattr(child, 'get_name', lambda: "Unnamed App")()
                    print("DEBUG: Found potential application object: %s" % app_name_found)
                    apps.append(child)
                    break
        except Exception as find_err:
            print("WARN: Error finding application object: %s" % find_err)

        if not apps:
            raise RuntimeError("No compilable application found in project '%s'" % project_name)
        target_app = apps[0]
        app_name = getattr(target_app, 'get_name', lambda: "Unnamed App (First Found)")()
        print("WARN: Compiling first found application: %s" % app_name)

    if not hasattr(target_app, 'build'):
        raise TypeError("Selected object '%s' is not an application or doesn't support build()." % app_name)

    print("DEBUG: Calling build() on app '%s'..." % app_name)
    target_app.build()
    print("DEBUG: Build command executed for application '%s'." % app_name)

    # Aggregate messages across every category we can probe (the old
    # 'first-non-empty-pattern-wins' logic missed Build/Compile messages
    # because their category isn't the IDE's default-active one).
    messages = _extract_all_messages(target_app, script_engine)
    messages_json, errors, warnings, infos, others = _render_messages_block(messages)

    print("### COMPILE_MESSAGES_START ###")
    print(messages_json)
    print("### COMPILE_MESSAGES_END ###")
    print("Compile Initiated For Application: %s" % app_name)
    print("In Project: %s" % project_name)
    print("Errors: %d" % errors)
    print("Warnings: %d" % warnings)
    print("Infos: %d" % infos)
    print("Others: %d" % others)
    print("Total: %d" % len(messages))
    print("SCRIPT_SUCCESS: Application compilation initiated.")
    sys.exit(0)
except Exception as e:
    detailed_error = traceback.format_exc()
    error_message = "Error initiating compilation for project %s: %s\n%s" % (PROJECT_FILE_PATH, e, detailed_error)
    print(error_message)
    print("SCRIPT_ERROR: %s" % error_message)
    sys.exit(1)
