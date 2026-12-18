package demo;

import ai.confiqure.Confiqure;
import org.springframework.web.bind.annotation.*;

/** FLOW: tells who a WhatsApp user is. */
@Confiqure.Tool
@RestController
@RequestMapping("/api/tools/whatsapp")
public class WhatsappTool {
    /** Who this WhatsApp user is. */
    @Confiqure.WhatsappSignIn
    @PostMapping("/sign-in")
    public Confiqure.WhatsappSignInResult signIn(@RequestBody Confiqure.WhatsappSignInRequest who) { return null; }

    /** A regular operation of the same class. */
    @PostMapping("/plans")
    public PlanList plans(@RequestBody PlanQuery q) { return null; }
}
