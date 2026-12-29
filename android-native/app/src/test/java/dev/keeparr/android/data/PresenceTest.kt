package dev.keeparr.android.data

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class PresenceTest {
    private fun update(vararg editors: JSONObject) =
        JSONObject().put("type", "presence-update").put("noteId", 7).put("activeEditors", JSONArray(editors.toList()))

    private fun user(id: Long, username: String, displayName: String? = null) =
        JSONObject().put("id", id).put("username", username).apply { if (displayName != null) put("displayName", displayName) else put("displayName", JSONObject.NULL) }

    @Test
    fun theCurrentUserIsNeverListed() {
        assertEquals(emptyList<String>(), NativeProtocol.activeEditors(update(user(1, "paolo", "Paolo")), selfId = 1))
        assertEquals(listOf("Lisa"), NativeProtocol.activeEditors(update(user(1, "paolo", "Paolo"), user(2, "lisa", "Lisa")), selfId = 1))
    }

    @Test
    fun othersUseTheirDisplayNameOrFallBackToUsername() {
        val names = NativeProtocol.activeEditors(update(user(2, "lisa", "Lisa"), user(3, "marco"), user(4, "anna", "")), selfId = 1)
        assertEquals(listOf("Lisa", "marco", "anna"), names)
    }

    @Test
    fun aMissingOrEmptyListMeansNobody() {
        assertEquals(emptyList<String>(), NativeProtocol.activeEditors(JSONObject().put("type", "presence-update").put("noteId", 7), selfId = 1))
        assertEquals(emptyList<String>(), NativeProtocol.activeEditors(update(), selfId = 1))
    }
}
