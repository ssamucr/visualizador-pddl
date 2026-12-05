; DOMINIO: las reglas del mundo (que existe y que acciones se pueden hacer)
; Nombre del dominio; el problema lo referencia con (:domain ...)
(define (domain Rover-battery)
; Capacidades de PDDL usadas: tipos y acciones basicas (STRIPS)
(:requirements :typing :strips)
; Tipos: categorias de objetos (blevel = nivel de bateria)
(:types rover waypoint store camera mode lander objective
       blevel battery
)

; Predicados: hechos que pueden ser verdaderos o falsos. ?x es una variable
(:predicates (at ?x - rover ?y - waypoint)  ; rover ?x esta en ?y
             (at_lander ?x - lander ?y - waypoint)  ; lander ?x esta en ?y
             (can_traverse ?r - rover ?x - waypoint ?y - waypoint)  ; rover puede moverse de ?x a ?y
	     (equipped_for_soil_analysis ?r - rover)  ; rover puede analizar suelo
             (equipped_for_rock_analysis ?r - rover)  ; rover puede analizar roca
             (equipped_for_imaging ?r - rover)  ; rover puede tomar fotos
             (empty ?s - store)  ; almacen vacio
             (have_rock_analysis ?r - rover ?w - waypoint)  ; rover tiene el analisis de roca de ?w
             (have_soil_analysis ?r - rover ?w - waypoint)  ; rover tiene el analisis de suelo de ?w
             (full ?s - store)  ; almacen lleno
	     (calibrated ?c - camera ?r - rover)  ; camara calibrada
	     (supports ?c - camera ?m - mode)  ; camara soporta el modo
             (available ?r - rover)  ; rover disponible
             (visible ?w - waypoint ?p - waypoint)  ; desde ?w se ve ?p
             (have_image ?r - rover ?o - objective ?m - mode)  ; rover tiene foto del objetivo en ese modo
             (communicated_soil_data ?w - waypoint)  ; suelo de ?w ya comunicado
             (communicated_rock_data ?w - waypoint)  ; roca de ?w ya comunicada
             (communicated_image_data ?o - objective ?m - mode)  ; imagen ya comunicada
	     (at_soil_sample ?w - waypoint)  ; hay muestra de suelo en ?w
	     (at_rock_sample ?w - waypoint)  ; hay muestra de roca en ?w
             (visible_from ?o - objective ?w - waypoint)  ; objetivo visible desde ?w
	     (store_of ?s - store ?r - rover)  ; almacen que pertenece al rover
	     (calibration_target ?i - camera ?o - objective)  ; objetivo usado para calibrar la camara
	     (on_board ?i - camera ?r - rover)  ; camara instalada en el rover
	     (channel_free ?l - lander)  ; canal del lander libre
            (battery_installed ?r - rover ?b - battery ?bmax ?bcur - blevel)  ; bateria del rover: nivel maximo y actual
	     (lower ?l1 ?l2 - blevel)  ; nivel ?l1 es menor que ?l2

)

	
; ACCIONES: cada una tiene :parameters (quien participa),
; :precondition (que debe cumplirse) y :effect (que cambia)

; Mover el rover de ?y a ?z; la bateria baja un nivel
(:action navigate-bat
:parameters (?r - rover ?y - waypoint ?z - waypoint
              ?b - battery ?bmax ?bcur ?bnext - blevel
) 
:precondition (and (can_traverse ?r ?y ?z) (available ?r) (at ?r ?y) 
                (visible ?y ?z)
                (battery_installed ?r ?b ?bmax ?bcur)
                (lower ?bnext ?bcur)
	    )
:effect (and (not (at ?r ?y)) (at ?r ?z)
             (not (battery_installed ?r ?b ?bmax ?bcur) )
             (battery_installed ?r ?b ?bmax ?bnext)
		)
)

; Recargar al maximo; el rover debe estar en el waypoint del lander
(:action recharge
:parameters (?r - rover ?l - lander ?w - waypoint
              ?b - battery ?bmax ?bcur - blevel
) 
:precondition (and (at ?r ?w) (at_lander ?l ?w)
                (battery_installed ?r ?b ?bmax ?bcur)
	    )
:effect (and 
             (not (battery_installed ?r ?b ?bmax ?bcur) )
             (battery_installed ?r ?b ?bmax ?bmax)
		)
)

; Tomar muestra de suelo; requiere equipo y almacen vacio
(:action sample_soil
:parameters (?r - rover ?s - store ?p - waypoint)
:precondition (and (at ?r ?p) (at_soil_sample ?p) (equipped_for_soil_analysis ?r) (store_of ?s ?r) (empty ?s)
		)
:effect (and (not (empty ?s)) (full ?s) (have_soil_analysis ?r ?p) (not (at_soil_sample ?p))
		)
)

; Tomar muestra de roca; requiere equipo y almacen vacio
(:action sample_rock
:parameters (?r - rover ?s - store ?p - waypoint)
:precondition (and (at ?r ?p) (at_rock_sample ?p) (equipped_for_rock_analysis ?r) (store_of ?s ?r)(empty ?s)
		)
:effect (and (not (empty ?s)) (full ?s) (have_rock_analysis ?r ?p) (not (at_rock_sample ?p))
		)
)

; Vaciar el almacen para poder tomar otra muestra
(:action drop
:parameters (?r - rover ?s - store)
:precondition (and (store_of ?s ?r) (full ?s)
		)
:effect (and (not (full ?s)) (empty ?s)
	)
)

; Calibrar la camara mirando su objetivo de calibracion
(:action calibrate
 :parameters (?r - rover ?i - camera ?t - objective ?w - waypoint)
 :precondition (and (equipped_for_imaging ?r) (calibration_target ?i ?t) (at ?r ?w) (visible_from ?t ?w)(on_board ?i ?r)
		)
 :effect (calibrated ?i ?r) 
)




; Fotografiar un objetivo en un modo; la camara pierde la calibracion
(:action take_image
 :parameters (?r - rover ?p - waypoint ?o - objective ?i - camera ?m - mode)
 :precondition (and (calibrated ?i ?r)
			 (on_board ?i ?r)
                      (equipped_for_imaging ?r)
                      (supports ?i ?m)
			  (visible_from ?o ?p)
                     (at ?r ?p)
               )
 :effect (and (have_image ?r ?o ?m)(not (calibrated ?i ?r))
		)
)


; Comunicar datos de suelo: rover en ?x, lander en ?y, con visibilidad entre ambos.
; available y channel_free se borran y se vuelven a poner: al final no cambian
(:action communicate_soil_data
 :parameters (?r - rover ?l - lander ?p - waypoint ?x - waypoint ?y - waypoint)
 :precondition (and (at ?r ?x)(at_lander ?l ?y)(have_soil_analysis ?r ?p) 
                   (visible ?x ?y)(available ?r)(channel_free ?l)
            )
 :effect (and (not (available ?r))(not (channel_free ?l))(channel_free ?l)
		(communicated_soil_data ?p)(available ?r)
	)
)

; Comunicar datos de roca (misma logica que suelo)
(:action communicate_rock_data
 :parameters (?r - rover ?l - lander ?p - waypoint ?x - waypoint ?y - waypoint)
 :precondition (and (at ?r ?x)(at_lander ?l ?y)(have_rock_analysis ?r ?p)
                   (visible ?x ?y)(available ?r)(channel_free ?l)
            )
 :effect (and (not (available ?r))(not (channel_free ?l))(channel_free ?l)(communicated_rock_data ?p)(available ?r)
          )
)


; Comunicar una imagen (misma logica que suelo)
(:action communicate_image_data
 :parameters (?r - rover ?l - lander ?o - objective ?m - mode ?x - waypoint ?y - waypoint)
 :precondition (and (at ?r ?x)(at_lander ?l ?y)(have_image ?r ?o ?m)(visible ?x ?y)(available ?r)(channel_free ?l)
            )
 :effect (and (not (available ?r))(not (channel_free ?l))(channel_free ?l)(communicated_image_data ?o ?m)(available ?r)
          )
)

)
